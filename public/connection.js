export const serverAddressKey = 'association-chains.server-origin';
export const defaultServerOrigin = 'http://127.0.0.1:3210';

export function parseServerAddress(value) {
  const address = value.trim();
  if (!address) throw new Error('Укажите адрес сервера.');
  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(address) ? address : 'http://' + address;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error('Укажите адрес наподобие localhost:3210.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Укажите только адрес и порт сервера, без пути и учётных данных.');
  }
  return url.origin;
}
