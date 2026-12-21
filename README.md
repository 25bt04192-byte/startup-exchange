# Startup Exchange

Startup Exchange is a marketplace prototype for buying and selling small online businesses.

## Local preview

1. Install Node.js 18 or newer.
2. Copy `.env.example` to `.env` and add private values. Never commit `.env` or paste secret keys into chat.
3. Run `node server.js` from this folder.
4. Open `http://localhost:3001`. Admin review is at `/admin`.

The local server stores submissions and test orders in JSON files under `data/`. That storage is for local preview only.

## Vercel deployment

The Vercel API uses Supabase for durable listing, order, and payment records. Before deploying:

1. Create a Supabase project and run `supabase/schema.sql` once in its SQL Editor.
2. In Vercel project settings, add these server-only environment variables for Production and Preview:
   - `SUPABASE_URL`
   - `SUPABASE_SECRET_KEY` (or the legacy `SUPABASE_SERVICE_ROLE_KEY`)
   - `ADMIN_TOKEN` (a long random value)
   - `RAZORPAY_KEY_ID`
   - `RAZORPAY_KEY_SECRET`
   - `RAZORPAY_WEBHOOK_SECRET` (needed for webhook updates)
3. Use Razorpay Test Mode first. Set `APP_URL` to the deployed HTTPS URL if using a local `.env` or the local server.
4. Deploy from the repository root. The home page is `index.html`; `/admin` opens the listing review page.
5. Configure a Razorpay webhook at `https://YOUR_DOMAIN/api/razorpay/webhook` for `order.paid`.

The Launch ($22), Growth ($179), and Scale ($499) tiers create server-side Razorpay Orders. Checkout verifies Razorpay's signature and confirms the payment is captured before saving it. USD checkout depends on the Razorpay account's currency and international payment settings; confirm USD support in the Razorpay Dashboard before using these prices.

## Marketplace features

- Search the marketplace and filter sale listings by business type, category, asking price, MRR, and revenue multiple.
- View seller-submitted company, revenue, customer, team, marketing channel, and technology details.
- Save and compare up to four startups in a buyer shortlist stored on the current device.
- Sellers can submit a free operating profile or a sale listing. Sale listings need a public buyer contact and a paid tier before they appear as deals.
- The free profile and sale tier prices are Startup Exchange's own: Free, Launch $22 one time, Growth $179 one time, Scale $499 one time, plus a 3% stated seller fee on a completed sale.
- Growth and Scale purchases receive featured or pinned placement for 30 days after payment. The $22 Launch tier publishes a standard sale listing.
- Dark, System, and Light appearance settings are available in the footer and persist on the current device.

## Product scope

- Listing fees are one-time paid tiers. The 3% completed-sale fee and third-party escrow are displayed pricing terms only; neither is charged or settled by this MVP.
- Listing revenue is self-reported. The app does not verify revenue with a provider.
- Seller accounts, identity checks, rate limiting, automated fraud review, refunds, and escrow workflows are not implemented.
- New listings start in `pending_review` and require admin approval before appearing publicly.
- Buyer inquiries open a prefilled email draft; there is no in-app buyer/seller chat, user account, or saved-list sync between devices.
- Promotions and 3% closing fees do not cover payment processing charges, escrow, acquisition agreements, or asset transfers. Complete those separately with the buyer, seller, and escrow provider.
- Before using a custom domain, buy it through your registrar, add it in Vercel project settings, and point its DNS records to Vercel. Domain purchase and checkout must be completed by the account owner.
