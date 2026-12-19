import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  X509Certificate,
} from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { atomicWriteTextDurable } from '../workspace-store';

export type CompanionCertificate = {
  keyPem: string;
  certPem: string;
  fingerprint: string;
};

type StoredCertificate = CompanionCertificate & {
  version: 1;
  createdAt: number;
};

function derLength(length: number) {
  if (length < 128) return Buffer.from([length]);
  const bytes: number[] = [];
  while (length) {
    bytes.unshift(length & 0xff);
    length >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function derTag(tag: number, content: Buffer) {
  return Buffer.concat([
    Buffer.from([tag]),
    derLength(content.length),
    content,
  ]);
}
function derSequence(...parts: Buffer[]) {
  return derTag(0x30, Buffer.concat(parts));
}
const nullValue = Buffer.from([0x05, 0x00]);
const oids = {
  sha256WithRsaEncryption: Buffer.from([
    0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b,
  ]),
  rsaEncryption: Buffer.from([
    0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01,
  ]),
  commonName: Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03]),
};
function sha256RsaAlgorithm() {
  return derSequence(oids.sha256WithRsaEncryption, nullValue);
}
function rsaAlgorithm() {
  return derSequence(oids.rsaEncryption, nullValue);
}
function integer(bytes: Buffer) {
  let value = Buffer.from(bytes);
  while (value.length > 1 && value[0] === 0) value = value.subarray(1);
  if (value[0] & 0x80) value = Buffer.concat([Buffer.alloc(1), value]);
  return derTag(0x02, value);
}
function bitString(bytes: Buffer) {
  return derTag(0x03, Buffer.concat([Buffer.alloc(1), bytes]));
}
function utf8String(value: string) {
  return derTag(0x0c, Buffer.from(value, 'utf8'));
}
function utcTime(date: Date) {
  const pad = (value: number) => String(value).padStart(2, '0');
  const text =
    String(date.getUTCFullYear()).slice(-2) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z';
  return derTag(0x17, Buffer.from(text, 'ascii'));
}
function distinguishedName(commonName: string) {
  return derSequence(
    derTag(0x31, derSequence(oids.commonName, utf8String(commonName)))
  );
}
function certificateDer(
  privateKeyPem: string,
  publicKeyPkcs1Der: Buffer,
  commonName: string
) {
  const serial = randomBytes(16);
  serial[0] &= 0x7f;
  if (!serial.some(Boolean)) serial[15] = 1;
  const version = derTag(0xa0, integer(Buffer.from([2])));
  const now = Date.now();
  const publicKeyInfo = derSequence(
    rsaAlgorithm(),
    bitString(publicKeyPkcs1Der)
  );
  const tbs = derSequence(
    version,
    integer(serial),
    sha256RsaAlgorithm(),
    distinguishedName(commonName),
    derSequence(
      utcTime(new Date(now - 24 * 60 * 60 * 1000)),
      utcTime(new Date(now + 10 * 365 * 24 * 60 * 60 * 1000))
    ),
    distinguishedName(commonName),
    publicKeyInfo
  );
  const signature = sign('sha256', tbs, privateKeyPem);
  return derSequence(tbs, sha256RsaAlgorithm(), bitString(signature));
}
function pem(label: string, der: Buffer) {
  return (
    `-----BEGIN ${label}-----\n` +
    der.toString('base64').replace(/.{1,64}/g, '$&\n') +
    `-----END ${label}-----\n`
  );
}
function derFromPem(value: string, label: string) {
  const match = value.match(
    new RegExp(
      `-----BEGIN ${label}-----\\s*([A-Za-z0-9+/=\\r\\n]+)\\s*-----END ${label}-----`
    )
  );
  if (!match) throw new Error('Invalid companion certificate');
  return Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
}
function fingerprintForCertificate(certPem: string) {
  return createHash('sha256')
    .update(derFromPem(certPem, 'CERTIFICATE'))
    .digest('hex');
}
function publicKeyMatches(keyPem: string, certPem: string) {
  try {
    const fromKey = createPublicKey(keyPem).export({
      format: 'der',
      type: 'pkcs1',
    });
    const fromCertificate = new X509Certificate(certPem).publicKey.export({
      format: 'der',
      type: 'pkcs1',
    });
    return Buffer.compare(fromKey, fromCertificate) === 0;
  } catch {
    return false;
  }
}
export function createCompanionCertificate(
  commonName = 'Ordin Companion'
): CompanionCertificate {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const keyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  const publicKeyDer = publicKey.export({ format: 'der', type: 'pkcs1' });
  const certPem = pem(
    'CERTIFICATE',
    certificateDer(keyPem, publicKeyDer, commonName)
  );
  return {
    keyPem,
    certPem,
    fingerprint: fingerprintForCertificate(certPem),
  };
}
function validStoredCertificate(value: unknown): value is StoredCertificate {
  const row = value as StoredCertificate;
  return (
    !!row &&
    typeof row === 'object' &&
    row.version === 1 &&
    typeof row.keyPem === 'string' &&
    typeof row.certPem === 'string' &&
    typeof row.fingerprint === 'string' &&
    /^[0-9a-f]{64}$/.test(row.fingerprint) &&
    Number.isFinite(row.createdAt) &&
    fingerprintForCertificate(row.certPem) === row.fingerprint &&
    publicKeyMatches(row.keyPem, row.certPem)
  );
}
export async function loadOrCreateCompanionCertificate(
  directory: string,
  commonName = 'Ordin Companion'
): Promise<CompanionCertificate> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, 'identity.json');
  try {
    const value: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (validStoredCertificate(value)) {
      return {
        keyPem: value.keyPem,
        certPem: value.certPem,
        fingerprint: value.fingerprint,
      };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
      // A damaged identity is replaced rather than silently accepting a key that
      // does not correspond to the pinned certificate.
    }
  }
  const certificate = createCompanionCertificate(commonName);
  const stored: StoredCertificate = {
    version: 1,
    createdAt: Date.now(),
    ...certificate,
  };
  await atomicWriteTextDurable(file, JSON.stringify(stored));
  return certificate;
}
