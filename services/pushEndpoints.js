const defaultHosts = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'];
const hosts = new Set((process.env.PUSH_ENDPOINT_HOSTS || defaultHosts.join(',')).split(',')
  .map(host => host.trim().toLowerCase()).filter(Boolean));

function allowedEndpoint(value) {
  const url = typeof value === 'string' && value.length <= 500 ? URL.parse(value) : null;
  return Boolean(url && url.protocol === 'https:' && hosts.has(url.hostname) && !url.port &&
    !url.username && !url.password && !url.hash);
}

function validKeys(keys) {
  const decodedLength = (value, bytes) =>
    typeof value === 'string' && /^[A-Za-z0-9_-]+={0,2}$/.test(value) &&
    Buffer.from(value, 'base64url').length === bytes;
  return decodedLength(keys?.p256dh, 65) && decodedLength(keys?.auth, 16);
}

module.exports = { allowedEndpoint, validKeys };
