# Startup Exchange MVP

## Run locally

1. Install Node.js 18 or newer.
2. Copy `.env.example` to `.env` and fill the private values. Never commit `.env` or paste secret keys into chat.
3. In Razorpay Dashboard, use Test Mode and copy the Key ID and Key Secret into `.env`.
4. Run `node server.js` from this project folder.
5. Open `http://localhost:3001`. Admin review: `/admin`.

## Razorpay checkout

The Launch ($22), Growth ($179), and Scale ($499) tiers create server-side Razorpay Orders and open Razorpay Standard Checkout. The server verifies the returned payment signature and checks the payment is captured before recording it. USD checkout requires the Razorpay account to support USD/international payments; if the account rejects USD, do not silently convert prices. Confirm the supported-currency and account settings in Razorpay Dashboard.

Configure a Razorpay webhook endpoint at `https://YOUR_DOMAIN/api/razorpay/webhook`, subscribe to `order.paid`, and enter the webhook secret as `RAZORPAY_WEBHOOK_SECRET`. The webhook verifies the raw request body signature before saving payment records. Set `APP_URL` to the deployed HTTPS origin before production.

## Still separate

The 3% completed-sale fee and third-party escrow are pricing terms only. They are not automatically charged by this listing-tier checkout. A verified paid tier is attached to its submitted listing and remains pending admin review. Listing submissions are still held for admin review; this app has no seller accounts or verified revenue provider integration.

Listings, orders, and payment records currently use local JSON files. Use a persistent database, HTTPS hosting, backups, rate limiting, seller verification, and refund/fulfillment workflows before public production launch. Test with Razorpay Test Mode before switching to live credentials.
