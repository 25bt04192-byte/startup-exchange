const router = require('../api/router');

module.exports = function dispatch(route) {
  return async function handler(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    url.searchParams.set('route', route);
    if (!url.searchParams.has('id') && req.query && req.query.id) {
      url.searchParams.set('id', String(req.query.id));
    }
    req.url = `${url.pathname}${url.search}`;
    return router(req, res);
  };
};
