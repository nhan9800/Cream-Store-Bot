import { config } from '../config.js';
import { db } from '../database/db.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import { encrypt } from '../utils/crypto.js';
import {
  createOAuthState,
  oauthStateCookieName,
  OAUTH_STATE_TTL_MS,
  parseCookieHeader,
  verifyOAuthState,
} from '../utils/oauthState.js';
import { snapshotGuildForRecovery, updateOauthMemberSnapshot } from './guildRecoveryService.js';
import { buildVerificationSuccessDmV2 } from './verificationPanelService.js';
import { resolveFreshVerificationRole, resolveVerificationRole } from './verificationRoleService.js';
import { createOAuthRequestGuard, DiscordOAuthRequestError, fetchDiscordOAuthJson } from './oauthRequestGuard.js';

const defaultRequestGuard = createOAuthRequestGuard({ database: db });
export const getOAuthRequestGuardHealth = () => defaultRequestGuard.getHealth({ clientId: config.clientId, store: currentOAuthStore() });
const completionTurns = new Map();
const grantVersionFields = ['access_token', 'refresh_token', 'token_expires_at', 'scopes', 'recovery_consent_at', 'verified_at'];
const snowflake = value => typeof value === 'string' && /^\d{17,20}$/.test(value);
class OAuthCompletionError extends Error {
  constructor(code, status) { super('OAuth completion unavailable'); this.code = code; this.status = status; }
}
function serializeCompletion(key, operation) {
  const task = (completionTurns.get(key) || Promise.resolve()).then(operation);
  const settled = task.then(() => {}, () => {});
  completionTurns.set(key, settled);
  void settled.then(() => { if (completionTurns.get(key) === settled) completionTurns.delete(key); });
  return task;
}

// So sánh key an toàn theo thời gian (chống timing attack), fail-closed nếu thiếu key.
function safeKeyMatch(provided) {
  const expected = process.env.BOT_API_KEY;
  if (!expected || !provided) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function isOAuthApiKeyAuthorized(req) {
  return safeKeyMatch(req?.headers?.['x-bot-api-key'] || req?.headers?.['X-Bot-Api-Key']);
}

function preventOAuthCaching(res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function currentOAuthStore() {
  return String(process.env.ENV_FILE || '').includes('store2') ? 'store2' : 'store1';
}

export function registerOauthRoutes(app, { database = db, configuration = config, fetchImpl = (...args) => fetch(...args), now = Date.now,
  requestGuard = defaultRequestGuard, encryptTokens = encrypt, snapshotGuild = snapshotGuildForRecovery,
  updateMemberSnapshot = updateOauthMemberSnapshot, buildSuccessDm = buildVerificationSuccessDmV2,
} = {}) {
  const scope = () => ({ clientId: configuration.clientId, store: currentOAuthStore() });
  let completionInitialized = false;
  const currentGrant = (guildId, discordId) => database.prepare(`SELECT access_token,refresh_token,token_expires_at,
    scopes,recovery_consent_at,verified_at FROM oauth_backups WHERE guild_id=? AND discord_id=?`).get(guildId, discordId);
  const sameGrant = (left, right) => !left || !right ? left === right : grantVersionFields.every(field => left[field] === right[field]);
  function initializeCompletion() {
    if (completionInitialized) return;
    database.exec(`CREATE TABLE IF NOT EXISTS oauth_verification_welcomes (
      client_id TEXT NOT NULL,store TEXT NOT NULL,guild_id TEXT NOT NULL,discord_id TEXT NOT NULL,role_id TEXT NOT NULL,
      status TEXT NOT NULL,attempted_at TEXT NOT NULL,message_id TEXT,
      PRIMARY KEY(client_id,store,guild_id,discord_id,role_id));`);
    completionInitialized = true;
  }
  function claimWelcome(member, role, guild, identity, assertCurrentGrant) {
    initializeCompletion();
    const keys = [identity.clientId, identity.store, guild.id, member.id, role.id];
    const claim = database.prepare(`INSERT INTO oauth_verification_welcomes
      (client_id,store,guild_id,discord_id,role_id,status,attempted_at) VALUES(?,?,?,?,?,'SENDING',?)
      ON CONFLICT(client_id,store,guild_id,discord_id,role_id) DO NOTHING`).run(...keys, new Date(now()).toISOString());
    if (!claim.changes) return;
    // A restart/unknown outcome never resends this optional welcome. The nonce
    // also bounds duplicates if the transport retries this exact send.
    const nonce = BigInt(`0x${createHash('sha256').update(JSON.stringify(keys)).digest('hex').slice(0, 16)}`).toString();
    return async () => {
      let receipt;
      try {
        assertCurrentGrant();
        receipt = await member.send({ ...buildSuccessDm({ guildId: guild.id, guildName: guild.name, roleName: role.name }),
          nonce, enforceNonce: true, allowedMentions: { parse: [], users: [], roles: [], repliedUser: false } });
      } catch { console.warn('[OAuth Verify] Optional welcome delivery incomplete'); }
      database.prepare(`UPDATE oauth_verification_welcomes SET status=?,message_id=?
        WHERE client_id=? AND store=? AND guild_id=? AND discord_id=? AND role_id=? AND status='SENDING'`)
        .run(snowflake(receipt?.id) ? 'SENT' : 'UNKNOWN', snowflake(receipt?.id) ? receipt.id : null, ...keys);
    };
  }
  const limited = (res, waitMs, local = false) => {
    const seconds = Math.max(1, Math.ceil(waitMs / 1000));
    res.setHeader('Retry-After', String(seconds));
    return res.status(429).send(buildErrorPage(local ? 'Vui lòng chờ trước khi xác minh tiếp' : 'Discord đang giới hạn xác minh',
      `Vui lòng chờ ít nhất ${seconds} giây rồi quay lại Discord. Không tải lại hoặc bấm xác minh liên tục; chưa có thêm yêu cầu cấp quyền nào được gửi.`));
  };
  const discordOAuthJson = (url, options) => {
    // Another callback can establish a cooldown while this flow awaits its
    // token response. Check before every new request, including profile lookup.
    const waitMs = requestGuard.retryAfter(scope());
    if (waitMs) throw new DiscordOAuthRequestError('RATE_LIMITED', { status: 429, retryAfterMs: waitMs });
    return fetchDiscordOAuthJson(url, options, { fetchImpl, now,
      onRateLimit: (retryMs, count, metadata) => metadata?.finalize
        ? requestGuard.finalizeCooldown(scope(), metadata.finalize, retryMs)
        : requestGuard.setCooldown(scope(), retryMs, count) });
  };
  
  // 1. Route redirect to Discord OAuth2 page
  app.get('/oauth/login', async (req, res) => {
    preventOAuthCaching(res);
    const guildId = String(req.query.guild_id || configuration.guildId || '').trim();
    const clientId = configuration.clientId;
    
    if (!clientId) {
      return res.status(500).send('CLIENT_ID is not configured in bot settings.');
    }
    if (!String(process.env.CLIENT_SECRET || '').trim() || !String(process.env.ENCRYPTION_KEY || '').trim()) {
      return res.status(503).send(buildErrorPage(
        'Recovery đang chờ cấu hình',
        'Owner cần hoàn tất khóa OAuth và mã hóa trên hosting trước khi người dùng xác minh.',
      ));
    }

    if (!/^\d{17,20}$/.test(guildId)) {
      return res.status(400).send(buildErrorPage('Server không hợp lệ', 'Liên kết xác minh không chứa Discord server hợp lệ.'));
    }
    const cookieName = oauthStateCookieName(clientId);
    const oldCookie = parseCookieHeader(req.headers.cookie)[cookieName];
    let reusableState;
    try {
      const old = verifyOAuthState(oldCookie, oldCookie, now());
      if (old.guildId === guildId && old.clientId === clientId && old.store === currentOAuthStore()
        && !requestGuard.wasClaimed({ ...scope(), state: oldCookie })) reusableState = oldCookie;
    } catch { /* New browser/guild/expired state gets a new signed flow. */ }
    const localWait = requestGuard.limit(req, { ...scope(), kind: 'login', validState: reusableState });
    if (localWait) return limited(res, localWait, true);
    const providerWait = requestGuard.retryAfter(scope());
    if (providerWait) return limited(res, providerWait);
    const discordClient = req.app.locals.discordClient;
    const guild = discordClient?.isReady?.()
      ? await discordClient.guilds.fetch(guildId).catch(() => null)
      : null;
    if (!guild) {
      return res.status(400).send(buildErrorPage('Không tìm thấy server', 'Bot chưa sẵn sàng hoặc không thuộc Discord server này.'));
    }

    const host = req.get('host');
    const protocol = req.secure || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    const baseUrl = String(configuration.publicBaseUrl || `${protocol}://${host}`).replace(/\/+$/, '');
    const redirectUri = `${baseUrl}/oauth/callback`;
    const state = reusableState || createOAuthState(guildId, now(), {
      clientId,
      store: currentOAuthStore(),
    });
    const secureCookie = baseUrl.startsWith('https://') ? '; Secure' : '';
    const oldCookiePath = new URL(redirectUri).pathname;
    const cookiePath = oldCookiePath.replace(/\/callback$/, '');
    res.setHeader('Set-Cookie', [
      `${cookieName}=${encodeURIComponent(state)}; Max-Age=${Math.floor(OAUTH_STATE_TTL_MS / 1000)}; Path=${cookiePath}; HttpOnly; SameSite=Lax${secureCookie}`,
      `${cookieName}=; Max-Age=0; Path=${oldCookiePath}; HttpOnly; SameSite=Lax${secureCookie}`,
    ]);
    const authorizeUrl = `https://discord.com/oauth2/authorize?${new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'identify guilds.join',
      state,
    }).toString()}`;
    
    res.redirect(authorizeUrl);
  });

  // 2. Route OAuth2 Callback
  app.get('/oauth/callback', async (req, res) => {
    preventOAuthCaching(res);
    const { code, state } = req.query;

    const clientSecret = process.env.CLIENT_SECRET;
    const clientId = configuration.clientId;

    const host = req.get('host');
    const protocol = req.secure || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    const baseUrl = String(configuration.publicBaseUrl || `${protocol}://${host}`).replace(/\/+$/, '');
    const redirectUri = `${baseUrl}/oauth/callback`;
    const cookieName = oauthStateCookieName(clientId);
    const cookies = parseCookieHeader(req.headers.cookie);
    let guildId;
    let verifiedState;
    try {
      verifiedState = verifyOAuthState(state, cookies[cookieName], now());
      if (verifiedState.clientId && verifiedState.clientId !== clientId) {
        throw new Error('Phiên xác minh thuộc ứng dụng Discord khác. Vui lòng mở lại nút xác minh tại đúng server.');
      }
      if (verifiedState.store && verifiedState.store !== currentOAuthStore()) {
        throw new Error('Phiên xác minh thuộc shop khác. Vui lòng mở lại nút xác minh tại đúng server.');
      }
      guildId = verifiedState.guildId;
    } catch (error) {
      const localWait = requestGuard.limit(req, { ...scope(), kind: 'callback-invalid' });
      if (localWait) return limited(res, localWait, true);
      return res.status(400).send(buildErrorPage('Phiên xác minh không hợp lệ', error.message));
    }
    const localWait = requestGuard.limit(req, { ...scope(), kind: 'callback', validState: state });
    if (localWait) return limited(res, localWait, true);
    const secureCookie = baseUrl.startsWith('https://') ? '; Secure' : '';
    const oldCookiePath = new URL(redirectUri).pathname;
    const cookiePath = oldCookiePath.replace(/\/callback$/, '');
    res.setHeader('Set-Cookie', [
      `${cookieName}=; Max-Age=0; Path=${cookiePath}; HttpOnly; SameSite=Lax${secureCookie}`,
      `${cookieName}=; Max-Age=0; Path=${oldCookiePath}; HttpOnly; SameSite=Lax${secureCookie}`,
    ]);
    if (req.query.error) {
      return res.status(400).send(buildErrorPage(
        'Discord chưa cấp quyền xác minh',
        req.query.error === 'access_denied'
          ? 'Bạn đã hủy hoặc từ chối ủy quyền. Vai trò chưa được cấp; hãy quay lại server và thử khi bạn sẵn sàng.'
          : 'Discord chưa cho phép hoàn tất ủy quyền. Nếu Discord báo bot bị hạn chế chống spam, hãy báo Owner để yêu cầu Discord xem xét. Không cần bấm thử liên tục.',
      ));
    }
    if (typeof code !== 'string' || !code || code.length > 4096) {
      return res.status(400).send(buildErrorPage('Thiếu mã xác minh', 'Không tìm thấy mã xác minh hợp lệ từ Discord. Vui lòng mở lại nút xác minh.'));
    }
    if (!String(clientSecret || '').trim() || !String(process.env.ENCRYPTION_KEY || '').trim()) {
      return res.status(503).send(buildErrorPage(
        'Recovery đang chờ cấu hình',
        'Owner cần hoàn tất khóa OAuth và mã hóa trên hosting trước khi người dùng xác minh.',
      ));
    }
    const providerWait = requestGuard.retryAfter(scope());
    if (providerWait) return limited(res, providerWait);
    if (!requestGuard.claim({ ...scope(), state, guildId, expiresAt: verifiedState.exp })) {
      return res.status(409).send(buildErrorPage('Phiên xác minh đã được tiếp nhận',
        'Phiên này đã được xử lý hoặc đang hoàn tất. Không cần tải lại liên tục; hãy kiểm tra vai trò trong Discord. Nếu chưa thành công, mở một phiên xác minh mới sau khi hết thời gian chờ.'));
    }

    try {
      // Exchange code for token
      const tokenData = await discordOAuthJson('https://discord.com/api/oauth2/token', {
        method: 'POST',
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'authorization_code',
          code: code,
          redirect_uri: redirectUri,
        }),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
      });

      const accessToken = tokenData?.access_token;
      const refreshToken = tokenData?.refresh_token;
      const scopes = typeof tokenData?.scope === 'string' ? tokenData.scope.trim() : '';
      if (typeof accessToken !== 'string' || !accessToken.trim() || typeof refreshToken !== 'string' || !refreshToken.trim()
        || !scopes.split(/\s+/).includes('identify') || !scopes.split(/\s+/).includes('guilds.join')) {
        throw new Error('Discord không cấp đủ quyền recovery bắt buộc.');
      }
      const expiresIn = typeof tokenData.expires_in === 'number'
        || typeof tokenData.expires_in === 'string' && /^\d+(?:\.\d+)?$/.test(tokenData.expires_in) ? Number(tokenData.expires_in) : NaN;
      if (!Number.isFinite(expiresIn) || expiresIn <= 0 || expiresIn > 31_536_000) {
        throw new Error('Discord không trả thời hạn token hợp lệ.');
      }
      const tokenExpiresAt = new Date(now() + expiresIn * 1000).toISOString();

      // Fetch user profile
      const userProfile = await discordOAuthJson('https://discord.com/api/users/@me', {
        headers: { Authorization: `Bearer ${accessToken}` }
      });

      if (!snowflake(userProfile?.id) || typeof userProfile.username !== 'string' || !userProfile.username.trim() || userProfile.bot) {
        throw new Error('Discord không trả danh tính thành viên hợp lệ.');
      }
      const discordId = userProfile.id;
      const username = `${userProfile.username}${userProfile.discriminator && userProfile.discriminator !== '0' ? '#' + userProfile.discriminator : ''}`;
      const email = userProfile.email || null;
      const avatar = userProfile.avatar || null;
      const discordClient = req.app.locals.discordClient;
      const identity = { ...scope(), guildId, discordId };
      const completed = await serializeCompletion(JSON.stringify(identity), async () => {
        // A queued callback takes its baseline only when its own turn begins.
        // The next member's verification is independent of this user's REST.
        const baseline = currentGrant(guildId, discordId);
        const assertCompletionScope = () => {
          if (discordClient?.user?.id !== identity.clientId || scope().clientId !== identity.clientId || scope().store !== identity.store
            || verifiedState.clientId && verifiedState.clientId !== identity.clientId
            || verifiedState.store && verifiedState.store !== identity.store) throw new OAuthCompletionError('COMPLETION_CHANGED', 409);
        };
        assertCompletionScope();
        const verifiedGuild = discordClient?.isReady?.()
          ? await discordClient.guilds.fetch(guildId).catch(() => null) : null;
        if (verifiedGuild?.id !== guildId) throw new OAuthCompletionError('MEMBER_UNVERIFIED', 400);
        const verifiedMember = await verifiedGuild.members.fetch({ user: discordId, force: true }).catch(() => null);
        if (verifiedMember?.id !== discordId || verifiedMember.guild?.id !== guildId || verifiedMember.partial === true
          || typeof verifiedMember.roles?.cache?.has !== 'function') throw new OAuthCompletionError('MEMBER_UNVERIFIED', 400);

        // Member REST reads do not refresh role permissions or the bot's own
        // hierarchy. Select only from one fresh role-list/member snapshot after
        // those waits; a stale cached alias must never authorize a role PUT.
        let role = null, roleRefreshFailed = false;
        try { role = await resolveFreshVerificationRole(verifiedGuild, { botId: identity.clientId }); }
        catch { roleRefreshFailed = true; }
        assertCompletionScope();
        if (verifiedGuild.id !== guildId || verifiedMember.guild?.id !== guildId) throw new OAuthCompletionError('MEMBER_UNVERIFIED', 400);

        const grant = database.transaction(() => {
          if (!sameGrant(baseline, currentGrant(guildId, discordId))) throw new OAuthCompletionError('COMPLETION_CHANGED', 409);
          database.prepare(`INSERT INTO oauth_backups (
            discord_id,guild_id,access_token,refresh_token,token_expires_at,username,email,avatar,scopes,recovery_consent_at,verified_at)
            VALUES(?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
            ON CONFLICT(discord_id,guild_id) DO UPDATE SET access_token=excluded.access_token,refresh_token=excluded.refresh_token,
            token_expires_at=excluded.token_expires_at,username=excluded.username,email=excluded.email,avatar=excluded.avatar,
            scopes=excluded.scopes,recovery_consent_at=CURRENT_TIMESTAMP,verified_at=CURRENT_TIMESTAMP`)
            .run(discordId,guildId,encryptTokens(accessToken),encryptTokens(refreshToken),tokenExpiresAt,username,email,avatar,scopes);
          return currentGrant(guildId, discordId);
        }).immediate();
        const assertCurrentGrant = () => {
          if (!sameGrant(grant, currentGrant(guildId, discordId))) throw new OAuthCompletionError('COMPLETION_CHANGED', 409);
        };
        let roleGranted = false, assignedRoleName = '', errorMsg = '', snapshotMember = verifiedMember, welcome;
        if (role) {
          const alreadyHadRole = verifiedMember.roles.cache.has(role.id);
          const roleStillSafe = () => resolveVerificationRole(verifiedGuild, { roles: {
            get: id => id === role.id ? role : undefined,
            find: predicate => predicate(role) ? role : undefined,
          } }) === role;
          try {
            assertCompletionScope(); assertCurrentGrant();
            if (!roleStillSafe()) throw new Error('Verification role eligibility changed');
            if (!alreadyHadRole) {
              const updated = await verifiedMember.roles.add(role);
              // Singular discord.js PUT returns a clone before Gateway updates
              // the original member; retain that confirmed role in the backup.
              if (updated?.id === discordId && updated.guild?.id === guildId && updated.roles?.cache?.has(role.id)) snapshotMember = updated;
            }
            // A consent change while Discord awaited its role response must not
            // trigger a welcome or a later recovery snapshot from this callback.
            assertCurrentGrant();
            if (!roleStillSafe()) throw new Error('Verification role eligibility changed');
            roleGranted = true; assignedRoleName = role.name;
            if (!alreadyHadRole) welcome = claimWelcome(verifiedMember, role, verifiedGuild, identity, assertCurrentGrant);
            assertCurrentGrant();
          } catch (error) {
            if (error instanceof OAuthCompletionError) throw error;
            console.warn('[OAuth Verify] Verification role update incomplete');
            errorMsg = 'Chưa cấp được vai trò xác minh. Vui lòng liên hệ hỗ trợ.';
          }
        } else errorMsg = roleRefreshFailed ? 'Chưa cập nhật được quyền vai trò xác minh. Vui lòng kiểm tra lại sau.'
          : 'Chưa tìm thấy vai trò xác minh an toàn với quyền hiện tại của bot.';
        assertCurrentGrant();
        updateMemberSnapshot(guildId, snapshotMember);
        return { verifiedGuild, roleGranted, assignedRoleName, errorMsg, welcome };
      });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(buildSuccessPage(username, completed.roleGranted, completed.assignedRoleName, completed.errorMsg, completed.verifiedGuild.name));
      if (completed.welcome) {
        // The optional DM cannot keep the successful browser response or the
        // next same-member callback waiting on Discord's REST cooldowns.
        void Promise.resolve().then(completed.welcome).catch(() => console.warn('[OAuth Verify] Optional welcome receipt incomplete'));
      }
      if (completed.roleGranted) {
        void Promise.resolve().then(() => snapshotGuild(completed.verifiedGuild))
          .catch(() => console.warn('[RECOVERY] OAuth snapshot refresh incomplete'));
      }

    } catch (err) {
      if (err instanceof OAuthCompletionError) {
        return res.status(err.status).send(buildErrorPage(err.code === 'MEMBER_UNVERIFIED' ? 'Không thể xác nhận thành viên' : 'Phiên xác minh đã thay đổi',
          err.code === 'MEMBER_UNVERIFIED' ? 'Bạn cần ở trong đúng server Cenar Store trước khi bật recovery backup.'
            : 'Quyền recovery đã thay đổi trong lúc xác minh. Chưa gửi thêm thông báo; hãy mở một phiên mới nếu bạn muốn cấp quyền lại.'));
      }
      if (err instanceof DiscordOAuthRequestError && err.code === 'RATE_LIMITED') {
        console.warn('[OAuth Verify] Discord rate limited; cooldown recorded');
        return limited(res, requestGuard.retryAfter(scope()) || err.retryAfterMs);
      }
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      const safeFailure = err instanceof DiscordOAuthRequestError && Number.isInteger(err.status)
        ? `Discord OAuth HTTP ${err.status}`
        : (timedOut ? 'Discord request timeout' : 'OAuth verification incomplete');
      console.error('[OAuth Verify] Callback failed:', safeFailure);
      res.status(timedOut ? 504 : 502).send(buildErrorPage(
        'Xác Minh Thất Bại',
        timedOut
          ? 'Discord phản hồi quá thời gian chờ. Chưa hoàn tất xác minh; hãy quay lại server và mở một phiên xác minh mới.'
          : 'Phiên kết nối Discord chưa hoàn tất. Vui lòng mở lại nút xác minh; nếu lỗi lặp lại, hãy mở ticket hỗ trợ.',
      ));
    }
  });

  // 3. Check if a Discord user is verified (used by admin API)
  app.get('/oauth/status/:discordId', (req, res) => {
    // The API key is server-to-server and must never travel in a URL where it
    // can be retained by browser history, referrers, access logs or analytics.
    if (!isOAuthApiKeyAuthorized(req)) {
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
    const { discordId } = req.params;
    const row = database.prepare('SELECT discord_id, username, verified_at FROM oauth_backups WHERE discord_id = ? LIMIT 1').get(discordId);
    if (row) {
      res.json({ verified: true, username: row.username, verified_at: row.verified_at });
    } else {
      res.json({ verified: false });
    }
  });
}

// ─────────────────────────────────────────────────
// HTML Page Builders
// ─────────────────────────────────────────────────

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>'"]/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;',
  })[character]);
}

function buildSuccessPage(username, roleGranted, roleName, errorMsg, guildName) {
  username = escapeHtml(username);
  roleName = escapeHtml(roleName);
  errorMsg = escapeHtml(errorMsg);
  guildName = escapeHtml(guildName);
  const isPartial = !roleGranted && errorMsg;
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Cenar Store — ${roleGranted ? 'Xác Minh Thành Công' : 'Xác Minh Hoàn Tất'}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700&display=swap" rel="stylesheet">
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Outfit', sans-serif;
      background: #0a0a0f;
      background-image:
        radial-gradient(ellipse at 20% 50%, rgba(124, 58, 237, 0.15) 0%, transparent 50%),
        radial-gradient(ellipse at 80% 20%, rgba(99, 102, 241, 0.1) 0%, transparent 40%);
      color: #f4f4f5;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .card {
      background: rgba(18, 18, 28, 0.85);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      border: 1px solid rgba(124, 58, 237, 0.25);
      border-radius: 24px;
      padding: 48px 40px;
      max-width: 520px;
      width: 100%;
      text-align: center;
      box-shadow: 0 0 60px rgba(124, 58, 237, 0.1), 0 20px 40px rgba(0,0,0,0.4);
      animation: fadeUp 0.7s ease-out both;
    }
    @keyframes fadeUp {
      from { opacity: 0; transform: translateY(24px); }
      to   { opacity: 1; transform: translateY(0); }
    }
    .icon-wrap {
      width: 88px; height: 88px;
      border-radius: 50%;
      display: flex; align-items: center; justify-content: center;
      font-size: 44px; margin: 0 auto 28px;
      animation: popIn 0.5s cubic-bezier(0.175, 0.885, 0.32, 1.275) 0.2s both;
    }
    @keyframes popIn {
      from { transform: scale(0); }
      to   { transform: scale(1); }
    }
    .icon-success {
      background: linear-gradient(135deg, #7C3AED, #4F46E5);
      box-shadow: 0 0 40px rgba(124, 58, 237, 0.5);
    }
    .icon-partial {
      background: linear-gradient(135deg, #D97706, #F59E0B);
      box-shadow: 0 0 40px rgba(245, 158, 11, 0.4);
    }
    h1 {
      font-size: 28px; font-weight: 700; margin-bottom: 10px;
      background: linear-gradient(135deg, #a78bfa, #818cf8);
      -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    }
    .subtitle {
      font-size: 15px; opacity: 0.7; margin-bottom: 28px; line-height: 1.6;
    }
    .info-box {
      background: rgba(124, 58, 237, 0.08);
      border: 1px solid rgba(124, 58, 237, 0.2);
      border-radius: 14px;
      padding: 20px 24px;
      margin-bottom: 24px;
      text-align: left;
    }
    .info-box.warning {
      background: rgba(245, 158, 11, 0.08);
      border-color: rgba(245, 158, 11, 0.25);
    }
    .info-row {
      display: flex; align-items: center; gap: 10px;
      font-size: 14px; padding: 6px 0;
      border-bottom: 1px solid rgba(255,255,255,0.05);
    }
    .info-row:last-child { border-bottom: none; }
    .info-row .label { opacity: 0.55; min-width: 90px; font-size: 13px; }
    .info-row .value { font-weight: 600; color: #a78bfa; }
    .badge {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 6px 16px; border-radius: 9999px;
      font-size: 13px; font-weight: 600; margin-bottom: 24px;
    }
    .badge-success { background: rgba(16,185,129,0.12); color: #34d399; border: 1px solid rgba(52,211,153,0.25); }
    .badge-warning { background: rgba(245,158,11,0.12); color: #fbbf24; border: 1px solid rgba(251,191,36,0.25); }
    .btn {
      display: inline-flex; align-items: center; gap: 8px;
      background: linear-gradient(135deg, #7C3AED, #4F46E5);
      color: white; text-decoration: none;
      padding: 14px 32px; border-radius: 14px;
      font-weight: 600; font-size: 15px;
      border: 1px solid rgba(255,255,255,0.1);
      box-shadow: 0 4px 16px rgba(124,58,237,0.3);
      transition: all 0.25s ease;
    }
    .btn:hover { transform: translateY(-2px); box-shadow: 0 8px 24px rgba(124,58,237,0.5); }
    .footer { margin-top: 32px; font-size: 12px; opacity: 0.35; }
    .steps { text-align: left; margin: 20px 0; }
    .step { display: flex; align-items: flex-start; gap: 12px; padding: 10px 0; font-size: 14px; }
    .step-icon { font-size: 18px; flex-shrink: 0; margin-top: 1px; }
    .step-text { line-height: 1.5; opacity: 0.85; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon-wrap ${isPartial ? 'icon-partial' : 'icon-success'}">${roleGranted ? '&#10003;' : '!'}</div>
    <h1>${roleGranted ? 'Xác Minh Thành Công!' : 'Xác Minh Hoàn Tất'}</h1>
    <p class="subtitle">Xin chào <strong>${username}</strong>! ${roleGranted ? 'Tài khoản của bạn đã được xác thực.' : 'Tài khoản được lưu nhưng có lỗi cấp quyền.'}</p>

    ${roleGranted
      ? `<div class="badge badge-success">Vai trò: ${roleName || 'Thành Viên'}</div>`
      : `<div class="badge badge-warning">${errorMsg}</div>`
    }

    <div class="info-box ${isPartial ? 'warning' : ''}">
      <div class="info-row">
        <span class="label">Tài khoản</span>
        <span class="value">${username}</span>
      </div>
      <div class="info-row">
        <span class="label">Server</span>
        <span class="value">${guildName || 'Cenar Store'}</span>
      </div>
      <div class="info-row">
        <span class="label">Trạng thái</span>
        <span class="value">${roleGranted ? 'OAuth recovery đã mã hóa' : 'Recovery đã lưu, chưa cấp vai trò'}</span>
      </div>
    </div>

    ${roleGranted ? `
    <div class="steps">
      <div class="step"><span class="step-icon">&rarr;</span><span class="step-text">Xem bảng giá sản phẩm trong kênh <strong>bảng-giá</strong></span></div>
      <div class="step"><span class="step-icon">&rarr;</span><span class="step-text">Mở ticket mua hàng trong kênh <strong>tạo-ticket</strong></span></div>
      <div class="step"><span class="step-icon">&rarr;</span><span class="step-text">Tham gia trò chuyện trong kênh <strong>thảo-luận</strong></span></div>
    </div>
    ` : ''}

    <a href="https://discord.com/app" class="btn">
      &larr; Quay lại Discord
    </a>
    <div class="footer">Cenar Store — Uy Tín &amp; Bảo Mật</div>
  </div>
</body>
</html>`;
}

function buildErrorPage(title, message) {
  title = escapeHtml(title);
  message = escapeHtml(message);
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Cenar Store — Xác Minh Thất Bại</title>
  <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;600;700&display=swap" rel="stylesheet">
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Outfit', sans-serif;
      background: #0a0a0f;
      background-image: radial-gradient(ellipse at 50% 50%, rgba(220, 38, 38, 0.1) 0%, transparent 60%);
      color: #f4f4f5;
      min-height: 100vh;
      display: flex; align-items: center; justify-content: center; padding: 20px;
    }
    .card {
      background: rgba(18, 18, 28, 0.9);
      border: 1px solid rgba(220, 38, 38, 0.25);
      border-radius: 24px; padding: 48px 40px;
      max-width: 480px; width: 100%; text-align: center;
      animation: fadeUp 0.6s ease-out both;
    }
    @keyframes fadeUp { from { opacity:0; transform:translateY(20px); } to { opacity:1; transform:translateY(0); } }
    .icon { font-size: 56px; margin-bottom: 24px; }
    h1 { font-size: 24px; font-weight: 700; color: #f87171; margin-bottom: 12px; }
    p { font-size: 14px; opacity: 0.75; line-height: 1.7; margin-bottom: 28px; }
    .btn {
      display: inline-block;
      background: rgba(220,38,38,0.15);
      border: 1px solid rgba(220,38,38,0.3);
      color: #f87171; text-decoration: none;
      padding: 12px 28px; border-radius: 12px; font-weight: 600;
      transition: all 0.2s;
    }
    .btn:hover { background: rgba(220,38,38,0.25); }
    .footer { margin-top: 28px; font-size: 12px; opacity: 0.3; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon" style="font-size:56px;margin-bottom:24px;">&#10007;</div>
    <h1>${title}</h1>
    <p>${message}</p>
    <a href="https://discord.com/app" class="btn">&larr; Quay lại Discord</a>
    <div class="footer">Cenar Store — Uy Tín &amp; Bảo Mật</div>
  </div>
</body>
</html>`;
}

