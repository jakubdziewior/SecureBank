import http from 'node:http';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const nscXml = readFileSync(new URL('../../android/app/src/main/res/xml/network_security_config.xml', import.meta.url), 'utf8');
const ANDROID_PINS = [...nscXml.matchAll(/<pin digest="SHA-256">([^<]+)<\/pin>/g)].map((m) => m[1]);
const appJson = JSON.parse(readFileSync(new URL('../../app.json', import.meta.url), 'utf8'));
const IOS_CA_PINS = (appJson.expo?.ios?.infoPlist?.NSAppTransportSecurity?.NSPinnedDomains?.['supabase.co']?.NSPinnedCAIdentities ?? [])
  .map((entry) => entry['SPKI-SHA256-BASE64']);

const env = Object.fromEntries(
  readFileSync(new URL('../../.env', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^['"]|['"]$/g, '')])
);

const host = new URL(env.EXPO_PUBLIC_SUPABASE_URL).hostname;
const anonKey = env.EXPO_PUBLIC_SUPABASE_ANON_KEY.trim();
const [mode = 'pinned', proxy = '127.0.0.1:8080'] = process.argv.slice(2);
const [proxyHost, proxyPort] = proxy.split(':');

const spkiPin = (cert) =>
  crypto
    .createHash('sha256')
    .update(new crypto.X509Certificate(cert.raw).publicKey.export({ type: 'spki', format: 'der' }))
    .digest('base64');

const chainPins = (socket) => {
  const pins = [];
  let cert = socket.getPeerCertificate(true);
  const seen = new Set();
  while (cert && cert.raw && !seen.has(cert.fingerprint256)) {
    seen.add(cert.fingerprint256);
    pins.push({ subject: cert.subject?.CN, pin: spkiPin(cert), leaf: pins.length === 0 });
    cert = cert.issuerCertificate;
  }
  return pins;
};

const checkDirectPins = () => {
  const direct = tls.connect({ host, port: 443, servername: host, minVersion: 'TLSv1.2' }, () => {
    const chain = chainPins(direct);
    console.log(`TRYB: direct-pins - polaczenie bez proxy z ${host}:443 (${direct.getProtocol()})`);
    for (const p of chain) {
      const android = ANDROID_PINS.includes(p.pin) ? 'Android pin-set' : '';
      const ios = !p.leaf && IOS_CA_PINS.includes(p.pin) ? 'iOS NSPinnedCAIdentities' : '';
      console.log(`  ${p.subject}: ${p.pin} ${[android, ios].filter(Boolean).join(' + ') || '(brak w konfiguracji)'}`);
    }
    const androidOk = chain.some((p) => ANDROID_PINS.includes(p.pin));
    const iosOk = chain.some((p) => !p.leaf && IOS_CA_PINS.includes(p.pin));
    console.log(`WYNIK: Android ${androidOk ? 'ZGODNY' : 'NIEZGODNY'}, iOS ${iosOk ? 'ZGODNY' : 'NIEZGODNY'} z aktualnym lancuchem serwera`);
    direct.end();
    process.exit(androidOk && iosOk ? 0 : 1);
  });
  direct.on('error', (e) => {
    console.log(`WYNIK: brak polaczenia z serwerem - ${e.code || ''} ${e.message}`);
    process.exit(1);
  });
};

const runThroughProxy = () => {
  const mitmCa = readFileSync(join(homedir(), '.mitmproxy', 'mitmproxy-ca-cert.pem'));
  const options = {
    'no-pinning': { ca: [mitmCa, ...tls.rootCertificates], pins: null, label: 'klient ufa CA proxy, bez przypinania (jak aplikacja bez ochrony / przegladarka z CA uzytkownika)' },
    pinned: { ca: [mitmCa, ...tls.rootCertificates], pins: ANDROID_PINS, caOnly: false, label: `klient ufa CA proxy, ale wymaga pinu SPKI (pin-set z network_security_config.xml, ${ANDROID_PINS.length} piny)` },
    'ios-pinned': { ca: [mitmCa, ...tls.rootCertificates], pins: IOS_CA_PINS, caOnly: true, label: `klient ufa CA proxy, ale wymaga pinu CA (NSPinnedCAIdentities z app.json, ${IOS_CA_PINS.length} piny)` },
    'system-only': { ca: tls.rootCertificates, pins: null, label: 'klient ufa tylko certyfikatom systemowym (jak <certificates src="system"/> bez CA uzytkownika)' },
  }[mode];

  if (!options) {
    console.error('Tryby: direct-pins | no-pinning | pinned | ios-pinned | system-only');
    process.exit(2);
  }

  console.log(`TRYB: ${mode} - ${options.label}`);
  console.log(`CEL:  https://${host}/auth/v1/health przez proxy ${proxy}`);

  const connect = http.request({ host: proxyHost, port: Number(proxyPort), method: 'CONNECT', path: `${host}:443` });
  connect.on('connect', (res, socket) => {
    if (res.statusCode !== 200) {
      console.log(`WYNIK: proxy odrzucilo CONNECT (${res.statusCode})`);
      process.exit(1);
    }
    const secure = tls.connect({
      socket,
      servername: host,
      ca: options.ca,
      minVersion: 'TLSv1.2',
      checkServerIdentity: (hostname, cert) => {
        const identityError = tls.checkServerIdentity(hostname, cert);
        if (identityError) return identityError;
        if (!options.pins) return undefined;
        const pins = chainPins(secure).filter((p) => !(options.caOnly && p.leaf));
        console.log('LANCUCH WIDZIANY PRZEZ KLIENTA:');
        for (const p of pins) console.log(`  ${p.subject}: ${p.pin} ${options.pins.includes(p.pin) ? '(PRZYPIETY)' : '(obcy)'}`);
        if (!pins.some((p) => options.pins.includes(p.pin))) {
          return new Error('Certificate pinning failure: zaden klucz w lancuchu nie pasuje do pin-set');
        }
        return undefined;
      },
    });
    secure.on('secureConnect', () => {
      console.log(`TLS: zestawiony, wystawca certyfikatu serwera: ${secure.getPeerCertificate().issuer?.CN} (${secure.getProtocol()})`);
      secure.write(`GET /auth/v1/health HTTP/1.1\r\nHost: ${host}\r\napikey: ${anonKey}\r\nAuthorization: Bearer ${anonKey}\r\nConnection: close\r\n\r\n`);
    });
    let body = '';
    secure.on('data', (chunk) => (body += chunk.toString('utf8')));
    secure.on('end', () => {
      console.log(`WYNIK: polaczenie udane, odpowiedz: ${body.split('\r\n')[0]}`);
      console.log('       naglowek Authorization z JWT przeszedl przez proxy w postaci jawnej dla proxy');
      process.exit(0);
    });
    secure.on('error', (e) => {
      console.log(`WYNIK: POLACZENIE ZERWANE PRZEZ KLIENTA - ${e.code || ''} ${e.message}`);
      console.log('       zadne dane zapytania (JWT, apikey) nie zostaly wyslane');
      process.exit(0);
    });
  });
  connect.on('error', (e) => {
    console.log(`WYNIK: brak polaczenia z proxy - ${e.message}`);
    process.exit(1);
  });
  connect.end();
};

if (mode === 'direct-pins') {
  checkDirectPins();
} else {
  runThroughProxy();
}
