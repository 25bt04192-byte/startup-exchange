const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = __dirname;
try {
  for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
} catch {}
const htmlPath = path.join(root, 'Startup Exchange.html');
const dataDir = path.join(root, 'data');
const listingsPath = path.join(dataDir, 'listings.json');
const ordersPath = path.join(dataDir, 'orders.json');
const paymentsPath = path.join(dataDir, 'payments.json');
const port = Number(process.env.PORT || 3000);
const adminToken = process.env.ADMIN_TOKEN || '';
const razorpayKeyId = process.env.RAZORPAY_KEY_ID || '';
const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET || '';
const razorpayWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
const appUrl = (process.env.APP_URL || `http://localhost:${port}`).replace(/\/$/, '');
const saleTiers = { launch: { name: 'Launch Sale Listing', amount: 2200 }, growth: { name: 'Growth Sale Listing', amount: 17900 }, scale: { name: 'Scale Sale Listing', amount: 49900 } };

function readListings() {
  try { return JSON.parse(fs.readFileSync(listingsPath, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}
function readPayments() {
  try { return JSON.parse(fs.readFileSync(paymentsPath, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}
function readOrders() {
  try { return JSON.parse(fs.readFileSync(ordersPath, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}
function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}
function handleHostedApi(req, res, url) {
  if (!process.env.VERCEL || !url.pathname.startsWith('/api/')) return false;
  const routes = new Map([
    ['/api/health', 'health'],
    ['/api/listings', 'listings'],
    ['/api/checkout', 'checkout'],
    ['/api/checkout/verify', 'checkout-verify'],
    ['/api/razorpay/webhook', 'razorpay-webhook'],
    ['/api/admin/listings', 'admin-listings'],
    ['/api/admin/payments', 'admin-payments'],
  ]);
  let route = routes.get(url.pathname) || '';
  let id = '';
  if (!route) {
    const match = url.pathname.match(/^\/api\/admin\/listings\/([a-f0-9-]{36})$/i);
    if (match) { route = 'admin-listing'; id = match[1]; }
  }
  if (!route) return false;
  const target = new URL('http://localhost/api/router');
  target.searchParams.set('route', route);
  if (id) target.searchParams.set('id', id);
  req.url = `${target.pathname}${target.search}`;
  require('./api/router')(req, res);
  return true;
}
function collect(req) {
  return new Promise((resolve, reject) => {
    let raw = ''; req.on('data', chunk => { raw += chunk; if (raw.length > 20000) { reject(new Error('Request too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (handleHostedApi(req, res, url)) return;
  if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { ok: true });
  if (req.method === 'GET' && url.pathname === '/api/listings') {
    try { return send(res, 200, readListings().filter(x => x.status === 'approved' && (!Number(x.ask) || x.paidTier))); }
    catch { return send(res, 500, { error: 'Could not read listings.' }); }
  }
  if (req.method === 'POST' && url.pathname === '/api/checkout') {
    if (!razorpayKeyId || !razorpayKeySecret) return send(res, 503, { error: 'Razorpay is not configured. Add your test keys to .env first.' });
    try {
      const input = await collect(req), tier = saleTiers[input.tier];
      if (!tier) return send(res, 400, { error: 'Choose a valid sale listing tier.' });
      const listingId = String(input.listingId || '');
      const listings = readListings(), listing = listings.find(item => item.id === listingId && item.status !== 'rejected');
      if (!listing || !Number(listing.ask) || !listing.contactPublic) return send(res, 400, { error: 'Submit a sale listing with a public buyer contact email before purchasing a sale tier.' });
      const receipt = `se_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const response = await fetch('https://api.razorpay.com/v1/orders', { method: 'POST', headers: { Authorization: `Basic ${Buffer.from(`${razorpayKeyId}:${razorpayKeySecret}`).toString('base64')}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: tier.amount, currency: 'USD', receipt, notes: { tier: input.tier, product: 'Startup Exchange sale listing' } }) });
      const order = await response.json();
      if (!response.ok) return send(res, 502, { error: order.error?.description || 'Razorpay could not create an order.' });
      fs.mkdirSync(dataDir, { recursive: true });
      const orders = readOrders(); orders.push({ orderId: order.id, listingId, tier: input.tier, amount: tier.amount, currency: 'USD', status: 'created', createdAt: new Date().toISOString() });
      fs.writeFileSync(ordersPath, JSON.stringify(orders, null, 2));
      return send(res, 200, { keyId: razorpayKeyId, orderId: order.id, amount: tier.amount, currency: 'USD', name: tier.name });
    } catch (err) { return send(res, 500, { error: err.message || 'Could not start checkout.' }); }
  }
  if (req.method === 'POST' && url.pathname === '/api/checkout/verify') {
    if (!razorpayKeySecret) return send(res, 503, { error: 'Razorpay is not configured.' });
    try {
      const input = await collect(req), orders = readOrders();
      const order = orders.find(o => o.orderId === input.razorpay_order_id);
      if (!order || typeof input.razorpay_payment_id !== 'string' || typeof input.razorpay_signature !== 'string') return send(res, 400, { error: 'Payment details do not match a Startup Exchange order.' });
      const expected = require('node:crypto').createHmac('sha256', razorpayKeySecret).update(`${order.orderId}|${input.razorpay_payment_id}`).digest('hex');
      const a = Buffer.from(expected), b = Buffer.from(input.razorpay_signature);
      if (a.length !== b.length || !require('node:crypto').timingSafeEqual(a, b)) return send(res, 400, { error: 'Razorpay payment signature is invalid.' });
      const check = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(input.razorpay_payment_id)}`, { headers: { Authorization: `Basic ${Buffer.from(`${razorpayKeyId}:${razorpayKeySecret}`).toString('base64')}` } });
      const payment = await check.json();
      if (!check.ok || payment.order_id !== order.orderId || payment.status !== 'captured' || payment.amount !== order.amount || payment.currency !== order.currency.toUpperCase()) return send(res, 409, { error: 'Payment is not confirmed as captured yet. Check Razorpay before fulfilling.' });
      order.status = 'paid'; order.paymentId = payment.id; order.paidAt = new Date().toISOString();
      fs.writeFileSync(ordersPath, JSON.stringify(orders, null, 2));
      const listings = readListings(), listing = listings.find(item => item.id === order.listingId);
      if (listing) { listing.paidTier = order.tier; listing.paidAt = order.paidAt; fs.writeFileSync(listingsPath, JSON.stringify(listings, null, 2)); }
      const payments = readPayments();
      if (!payments.some(p => p.paymentId === payment.id)) payments.push({ orderId: order.orderId, paymentId: payment.id, tier: order.tier, amount: payment.amount, currency: payment.currency, status: payment.status, email: payment.email || null, createdAt: order.paidAt });
      fs.writeFileSync(paymentsPath, JSON.stringify(payments, null, 2));
      return send(res, 200, { ok: true, tier: order.tier });
    } catch (err) { return send(res, 500, { error: err.message || 'Could not verify payment.' }); }
  }
  if (req.method === 'POST' && url.pathname === '/api/razorpay/webhook') {
    if (!razorpayWebhookSecret) return send(res, 503, { error: 'Razorpay webhook is not configured.' });
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 1000000) return send(res, 413, { error: 'Webhook too large.' }); chunks.push(chunk); }
      const raw = Buffer.concat(chunks), received = req.headers['x-razorpay-signature'] || '';
      const expected = require('node:crypto').createHmac('sha256', razorpayWebhookSecret).update(raw).digest('hex');
      const a = Buffer.from(expected), b = Buffer.from(received);
      if (a.length !== b.length || !require('node:crypto').timingSafeEqual(a, b)) return send(res, 400, { error: 'Invalid webhook signature.' });
      const event = JSON.parse(raw.toString('utf8'));
      if (event.event === 'order.paid') {
        const payment = event.payload?.payment?.entity, orderId = payment?.order_id;
        const orders = readOrders(), order = orders.find(o => o.orderId === orderId);
        if (order && payment.status === 'captured' && payment.amount === order.amount && payment.currency === order.currency.toUpperCase()) {
          order.status = 'paid'; order.paymentId = payment.id; order.paidAt = new Date().toISOString();
          fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(ordersPath, JSON.stringify(orders, null, 2));
          const listings = readListings(), listing = listings.find(item => item.id === order.listingId);
          if (listing) { listing.paidTier = order.tier; listing.paidAt = order.paidAt; fs.writeFileSync(listingsPath, JSON.stringify(listings, null, 2)); }
          const payments = readPayments();
          if (!payments.some(p => p.paymentId === payment.id)) { payments.push({ orderId, paymentId: payment.id, tier: order.tier, amount: payment.amount, currency: payment.currency, status: payment.status, email: payment.email || null, createdAt: order.paidAt }); fs.writeFileSync(paymentsPath, JSON.stringify(payments, null, 2)); }
        }
      }
      return send(res, 200, { received: true });
    } catch { return send(res, 400, { error: 'Invalid webhook payload.' }); }
  }
  if (req.method === 'POST' && url.pathname === '/api/listings') {
    try {
      const input = await collect(req);
      const name = String(input.name || '').trim();
      const desc = String(input.desc || '').trim();
      const mrr = Number(input.mrr || 0), ask = Number(input.ask || 0);
      const website = String(input.website || '').trim();
      let websiteUrl;
      try { websiteUrl = new URL(website); } catch { return send(res, 400, { error: 'Enter a valid business website.' }); }
      if (!['http:', 'https:'].includes(websiteUrl.protocol) || website.length > 2048) return send(res, 400, { error: 'Enter a valid business website.' });
      const contactPublic = input.contactPublic === true;
      const contactEmail = contactPublic ? String(input.contactEmail || '').trim().toLowerCase() : '';
      if (contactPublic && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) return send(res, 400, { error: 'Enter a valid public buyer contact email.' });
      if (ask > 0 && !contactPublic) return send(res, 400, { error: 'Sale listings need a public buyer contact email.' });
      const margin = Number(input.margin || 0);
      if (!Number.isFinite(margin) || margin < 0 || margin > 100) return send(res, 400, { error: 'Profit margin must be between 0 and 100 percent.' });
      const revenueHistory = Array.isArray(input.revenueHistory) ? input.revenueHistory.map(Number) : [];
      if (revenueHistory.length && (revenueHistory.length !== 12 || revenueHistory.some(value => !Number.isFinite(value) || value < 0 || value > 1000000000))) return send(res, 400, { error: 'Revenue history must contain 12 non-negative monthly values.' });
      const list = value => Array.isArray(value) ? value.map(item => String(item).trim()).filter(Boolean).slice(0, 12) : [];
      if (name.length < 2 || name.length > 80) return send(res, 400, { error: 'Startup name must be 2–80 characters.' });
      if (desc.length > 1200) return send(res, 400, { error: 'Description is too long.' });
      if (!Number.isFinite(mrr) || mrr < 0 || mrr > 1000000000 || !Number.isFinite(ask) || ask < 0 || ask > 1000000000) return send(res, 400, { error: 'Revenue and asking price must be valid non-negative amounts.' });
      fs.mkdirSync(dataDir, { recursive: true });
      const listings = readListings();
      const listing = { id: require('node:crypto').randomUUID(), name, category: String(input.cat || 'Other').slice(0, 60), type: String(input.type || 'SaaS').slice(0, 40), website: websiteUrl.toString(), contactPublic, contactEmail, mrr, ask, growth: null, margin, city: String(input.city || '').trim().slice(0, 100) || 'Not provided', year: Math.min(2100, Math.max(1990, Number(input.year) || new Date().getFullYear())), description: desc, founder: String(input.founder || 'Not provided').slice(0, 100), audience: ['B2B', 'B2C', 'Both'].includes(input.audience) ? input.audience : 'Not provided', team: Math.max(0, Math.min(500, Number(input.team) || 0)), channels: list(input.channels), stack: list(input.stack), revenueHistory, status: 'pending_review', createdAt: new Date().toISOString() };
      listings.push(listing); fs.writeFileSync(listingsPath, JSON.stringify(listings, null, 2));
      return send(res, 201, { id: listing.id, status: listing.status });
    } catch (err) { return send(res, err.message === 'Invalid JSON' ? 400 : 500, { error: err.message || 'Submission failed.' }); }
  }
  if (url.pathname.startsWith('/api/admin/')) {
    if (!adminToken) return send(res, 503, { error: 'Set ADMIN_TOKEN before using admin tools.' });
    if (req.headers.authorization !== `Bearer ${adminToken}`) return send(res, 401, { error: 'Admin sign-in required.' });
    if (req.method === 'GET' && url.pathname === '/api/admin/listings') {
      try { return send(res, 200, readListings()); } catch { return send(res, 500, { error: 'Could not read listings.' }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/admin/payments') {
      try { return send(res, 200, readPayments()); } catch { return send(res, 500, { error: 'Could not read payments.' }); }
    }
    const match = url.pathname.match(/^\/api\/admin\/listings\/([a-f0-9-]+)$/i);
    if (req.method === 'PATCH' && match) {
      try {
        const body = await collect(req);
        if (!['approved', 'rejected', 'pending_review'].includes(body.status)) return send(res, 400, { error: 'Invalid review status.' });
        const listings = readListings();
        const listing = listings.find(item => item.id === match[1]);
        if (!listing) return send(res, 404, { error: 'Listing not found.' });
        listing.status = body.status; listing.reviewedAt = new Date().toISOString();
        fs.writeFileSync(listingsPath, JSON.stringify(listings, null, 2));
        return send(res, 200, listing);
      } catch { return send(res, 500, { error: 'Review update failed.' }); }
    }
  }
  if (req.method === 'GET' && url.pathname === '/admin') {
    try { return send(res, 200, fs.readFileSync(path.join(root, 'admin.html'), 'utf8'), 'text/html; charset=utf-8'); }
    catch { return send(res, 500, 'Admin file not found.', 'text/plain; charset=utf-8'); }
  }
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    try { return send(res, 200, fs.readFileSync(htmlPath, 'utf8'), 'text/html; charset=utf-8'); }
    catch { return send(res, 500, 'App file not found.', 'text/plain; charset=utf-8'); }
  }
  return send(res, 404, { error: 'Not found.' });
});
server.listen(port, () => console.log(`Startup Exchange listening on http://localhost:${port}`));
