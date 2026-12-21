const crypto = require('node:crypto');

const saleTiers = {
  launch: { name: 'Launch Sale Listing', amount: 2200 },
  growth: { name: 'Growth Sale Listing', amount: 17900 },
  scale: { name: 'Scale Sale Listing', amount: 49900 },
};

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 20000) throw Object.assign(new Error('Request too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('Invalid JSON.'), { status: 400 }); }
}

async function readRaw(req) {
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody;
  if (typeof req.rawBody === 'string') return Buffer.from(req.rawBody);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1000000) throw Object.assign(new Error('Webhook too large.'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function databaseConfig() {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) throw Object.assign(new Error('Hosted storage is not configured.'), { status: 503 });
  return { base: base.replace(/\/$/, ''), key };
}

async function db(table, query = {}, { method = 'GET', body, prefer } = {}) {
  const { base, key } = databaseConfig();
  const url = new URL(`${base}/rest/v1/${table}`);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, String(value));
  const headers = { apikey: key, Accept: 'application/json' };
  // Current sb_secret_* keys are API keys, not JWTs. Legacy service_role keys are JWTs.
  if (!key.startsWith('sb_')) headers.Authorization = `Bearer ${key}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const response = await fetch(url, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) {
    console.error(`Supabase request failed with status ${response.status}`);
    throw Object.assign(new Error('Hosted storage request failed.'), { status: 502 });
  }
  if (!text) return null;
  try { return JSON.parse(text); }
  catch { throw Object.assign(new Error('Hosted storage returned invalid data.'), { status: 502 }); }
}

async function findListing(id) {
  const rows = await db('se_listings', { select: 'id,payload', id: `eq.${id}`, limit: '1' });
  return rows[0] || null;
}

async function findOrder(orderId) {
  const rows = await db('se_orders', { select: '*', order_id: `eq.${orderId}`, limit: '1' });
  return rows[0] || null;
}

async function savePayment(order, payment) {
  const paidAt = new Date().toISOString();
  await db('se_orders', { order_id: `eq.${order.order_id}` }, {
    method: 'PATCH', body: { status: 'paid', payment_id: payment.id, paid_at: paidAt }, prefer: 'return=minimal',
  });
  const row = await findListing(order.listing_id);
  if (row) {
    await db('se_listings', { id: `eq.${row.id}` }, {
      method: 'PATCH',
      body: { payload: { ...row.payload, paidTier: order.tier, paidAt } },
      prefer: 'return=minimal',
    });
  }
  await db('se_payments', { on_conflict: 'payment_id' }, {
    method: 'POST',
    body: {
      payment_id: payment.id,
      order_id: order.order_id,
      payload: {
        orderId: order.order_id,
        paymentId: payment.id,
        tier: order.tier,
        amount: payment.amount,
        currency: payment.currency,
        status: payment.status,
        email: payment.email || null,
        createdAt: paidAt,
      },
    },
    prefer: 'resolution=ignore-duplicates,return=minimal',
  });
  return paidAt;
}

function authorized(req) {
  const token = process.env.ADMIN_TOKEN;
  if (!token) return { ok: false, status: 503, error: 'Admin access is not configured.' };
  if (req.headers.authorization !== `Bearer ${token}`) return { ok: false, status: 401, error: 'Admin sign-in required.' };
  return { ok: true };
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const route = url.searchParams.get('route') || '';
  const id = url.searchParams.get('id') || '';
  const method = req.method || 'GET';

  if (route === 'health' && method === 'GET') return send(res, 200, { ok: true });

  if (route === 'listings' && method === 'GET') {
    const rows = await db('se_listings', {
      select: 'payload',
      'payload->>status': 'eq.approved',
      order: 'created_at.desc',
    });
    return send(res, 200, rows.map(row => row.payload).filter(listing => !Number(listing.ask) || listing.paidTier));
  }

  if (route === 'listings' && method === 'POST') {
    const input = await readJson(req);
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
    if (revenueHistory.length && (revenueHistory.length !== 12 || revenueHistory.some(value => !Number.isFinite(value) || value < 0 || value > 1000000000))) {
      return send(res, 400, { error: 'Revenue history must contain 12 non-negative monthly values.' });
    }
    const list = value => Array.isArray(value) ? value.map(item => String(item).trim()).filter(Boolean).slice(0, 12) : [];
    if (name.length < 2 || name.length > 80) return send(res, 400, { error: 'Startup name must be 2–80 characters.' });
    if (desc.length > 1200) return send(res, 400, { error: 'Description is too long.' });
    if (!Number.isFinite(mrr) || mrr < 0 || mrr > 1000000000 || !Number.isFinite(ask) || ask < 0 || ask > 1000000000) {
      return send(res, 400, { error: 'Revenue and asking price must be valid non-negative amounts.' });
    }
    const listing = {
      id: crypto.randomUUID(),
      name,
      category: String(input.cat || 'Other').slice(0, 60),
      type: String(input.type || 'SaaS').slice(0, 40),
      website: websiteUrl.toString(),
      contactPublic,
      contactEmail,
      mrr,
      ask,
      growth: null,
      margin,
      city: String(input.city || '').trim().slice(0, 100) || 'Not provided',
      year: Math.min(2100, Math.max(1990, Number(input.year) || new Date().getFullYear())),
      description: desc,
      founder: String(input.founder || 'Not provided').slice(0, 100),
      audience: ['B2B', 'B2C', 'Both'].includes(input.audience) ? input.audience : 'Not provided',
      team: Math.max(0, Math.min(500, Number(input.team) || 0)),
      channels: list(input.channels),
      stack: list(input.stack),
      revenueHistory,
      status: 'pending_review',
      createdAt: new Date().toISOString(),
    };
    await db('se_listings', {}, { method: 'POST', body: { id: listing.id, payload: listing }, prefer: 'return=minimal' });
    return send(res, 201, { id: listing.id, status: listing.status });
  }

  if (route === 'checkout' && method === 'POST') {
    const keyId = process.env.RAZORPAY_KEY_ID, keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) return send(res, 503, { error: 'Razorpay is not configured.' });
    const input = await readJson(req), tier = saleTiers[input.tier];
    if (!tier) return send(res, 400, { error: 'Choose a valid sale listing tier.' });
    const listingId = String(input.listingId || '');
    const listing = await findListing(listingId);
    if (!listing || listing.payload.status === 'rejected' || !Number(listing.payload.ask) || !listing.payload.contactPublic) return send(res, 400, { error: 'Submit a sale listing with a public buyer contact email before purchasing a sale tier.' });
    const receipt = `se_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ amount: tier.amount, currency: 'USD', receipt, notes: { tier: input.tier, product: 'Startup Exchange sale listing' } }),
    });
    const order = await response.json();
    if (!response.ok) return send(res, 502, { error: order.error?.description || 'Razorpay could not create an order.' });
    await db('se_orders', {}, {
      method: 'POST',
      body: { order_id: order.id, listing_id: listingId, tier: input.tier, amount: tier.amount, currency: 'USD', status: 'created' },
      prefer: 'return=minimal',
    });
    return send(res, 200, { keyId, orderId: order.id, amount: tier.amount, currency: 'USD', name: tier.name });
  }

  if (route === 'checkout-verify' && method === 'POST') {
    const keyId = process.env.RAZORPAY_KEY_ID, keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) return send(res, 503, { error: 'Razorpay is not configured.' });
    const input = await readJson(req);
    const order = await findOrder(String(input.razorpay_order_id || ''));
    if (!order || typeof input.razorpay_payment_id !== 'string' || typeof input.razorpay_signature !== 'string') {
      return send(res, 400, { error: 'Payment details do not match a Startup Exchange order.' });
    }
    const expected = crypto.createHmac('sha256', keySecret)
      .update(`${order.order_id}|${input.razorpay_payment_id}`).digest('hex');
    const a = Buffer.from(expected), b = Buffer.from(input.razorpay_signature);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return send(res, 400, { error: 'Razorpay payment signature is invalid.' });
    const check = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(input.razorpay_payment_id)}`, {
      headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}` },
    });
    const payment = await check.json();
    if (!check.ok || payment.order_id !== order.order_id || payment.status !== 'captured' || payment.amount !== order.amount || payment.currency !== order.currency) {
      return send(res, 409, { error: 'Payment is not confirmed as captured yet. Check Razorpay before fulfilling.' });
    }
    await savePayment(order, payment);
    return send(res, 200, { ok: true, tier: order.tier });
  }

  if (route === 'razorpay-webhook' && method === 'POST') {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) return send(res, 503, { error: 'Razorpay webhook is not configured.' });
    const raw = await readRaw(req);
    const received = req.headers['x-razorpay-signature'] || '';
    if (!raw || !received) return send(res, 400, { error: 'Webhook signature or raw body is missing.' });
    const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
    const a = Buffer.from(expected), b = Buffer.from(received);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return send(res, 400, { error: 'Invalid webhook signature.' });
    let event;
    try { event = JSON.parse(raw.toString('utf8')); } catch { return send(res, 400, { error: 'Invalid webhook payload.' }); }
    if (event.event === 'order.paid') {
      const payment = event.payload?.payment?.entity;
      const order = payment?.order_id ? await findOrder(payment.order_id) : null;
      if (order && payment.status === 'captured' && payment.amount === order.amount && payment.currency === order.currency) await savePayment(order, payment);
    }
    return send(res, 200, { received: true });
  }

  if (route === 'admin-listings' && method === 'GET') {
    const auth = authorized(req);
    if (!auth.ok) return send(res, auth.status, { error: auth.error });
    const rows = await db('se_listings', { select: 'payload', order: 'created_at.desc' });
    return send(res, 200, rows.map(row => row.payload));
  }

  if (route === 'admin-payments' && method === 'GET') {
    const auth = authorized(req);
    if (!auth.ok) return send(res, auth.status, { error: auth.error });
    const rows = await db('se_payments', { select: 'payload', order: 'created_at.desc' });
    return send(res, 200, rows.map(row => row.payload));
  }

  if (route === 'admin-listing' && method === 'PATCH') {
    const auth = authorized(req);
    if (!auth.ok) return send(res, auth.status, { error: auth.error });
    if (!/^[a-f0-9-]{36}$/i.test(id)) return send(res, 400, { error: 'Listing ID is invalid.' });
    const body = await readJson(req);
    if (!['approved', 'rejected', 'pending_review'].includes(body.status)) return send(res, 400, { error: 'Invalid review status.' });
    const row = await findListing(id);
    if (!row) return send(res, 404, { error: 'Listing not found.' });
    const listing = { ...row.payload, status: body.status, reviewedAt: new Date().toISOString() };
    await db('se_listings', { id: `eq.${id}` }, { method: 'PATCH', body: { payload: listing }, prefer: 'return=minimal' });
    return send(res, 200, listing);
  }

  return send(res, 404, { error: 'Not found.' });
}

module.exports = async function handler(req, res) {
  try { await handle(req, res); }
  catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 500;
    if (status >= 500) console.error('Startup Exchange API request failed.');
    send(res, status, { error: status === 500 ? 'The request could not be completed.' : error.message });
  }
};
