# Payment QR delivery when Discord limits guild uploads

Discord JSON error400001 means [file uploads have been limited for that guild](https://github.com/discord/discord-api-docs/blob/main/developers/topics/opcodes-and-status-codes.mdx). It is a Discord delivery restriction, not a failed PayOS invoice or failed payment. Code cannot remove the provider restriction.

`sendPaymentWithUploadFallback` retries that explicit rejection once with a native card without uploaded files. PayOS/Booking cards retain the same validated checkout URL and display instructions to open its QR on PayOS. VietQR uses its existing provider image URL and native bank/reference details. No extra QR host, webhook, account or application is introduced.

The helper remembers a restriction for15 minutes per guild (bounded200 entries), so subsequent invoices skip uploads during the cooldown. It does not retry rate limits, missing permissions or ambiguous network errors. Normal attachment delivery can resume after the cooldown if Discord permits it.

Before rebuilding a retry, paymentService rechecks canonical unpaid/pending state and the saved amount/link/expiry. Payment/message retries do not create another provider invoice, change amounts or record a payment. Existing cards are edited in place; missing messages may be recreated with a stable invoice nonce. Other edit failures are not converted into duplicate posts. Discord delivery failures preserve PayOS and return PAYMENT_DELIVERY_FAILED; `/qr` and AI order creation must not switch those invoices to VietQR.

An already paid or completed order must not receive another payable QR. Use the normal receipt/order workflow. No runtime/environment, catalog, order deadline or payment-confirmation policy changes are needed.

Focused validation: paymentUploadFallback, paymentUploadRestriction, qrUploadDeliveryGuard, paymentUnderpaymentGuard, paymentDuplicateRecovery, paymentRequestDeadline, customerFeatureLayout, bookingReceiptViews and aiSupportAutomation tests. Fixtures contain no real invoices or customer payment data.
