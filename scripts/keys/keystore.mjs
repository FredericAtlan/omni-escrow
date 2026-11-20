#!/usr/bin/env node
// Turns one private key, read on STANDARD INPUT, into a throwaway encrypted keystore (audit B13).
//
//   printf '%s' "$key" | node scripts/keys/keystore.mjs <keystore.json> <password-file> <label>
//
// The key never travels on a command line nor in an environment variable: the shell hands it over through a pipe
// (printf is a builtin, so no process ever carries it in its arguments), and cast / forge then sign with
// `--keystore <file> --password-file <file>`. Both files live in a private temporary folder (mode 700) that the
// calling script deletes on exit. Output: the public address (EIP-55) on standard output, nothing else. The key and
// the password are never printed, not even in an error message.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { ethers } from 'ethers';

const [out, pwFile, label = 'key'] = process.argv.slice(2);
const stop = (msg) => {
  process.stderr.write(`keystore: ${msg}\n`);
  process.exit(1);
};
if (!out || !pwFile) stop('usage: keystore.mjs <keystore.json> <password-file> <label> (key on stdin)');

let raw = '';
try {
  raw = readFileSync(0, 'utf8').trim();
} catch {
  stop(`${label}: no key on standard input`);
}
if (!raw) stop(`${label} empty (its value is never printed)`);
const key = raw.startsWith('0x') ? raw : `0x${raw}`;
if (!/^0x[0-9a-fA-F]{64}$/.test(key)) stop(`${label} is not a 32-byte hex private key (its value is never printed)`);

// One random password per run, shared by the keystores of that run; mode 600.
if (!existsSync(pwFile)) writeFileSync(pwFile, randomBytes(32).toString('hex'), { mode: 0o600 });
const password = readFileSync(pwFile, 'utf8');

let wallet;
try {
  wallet = new ethers.Wallet(key);
} catch {
  stop(`${label} rejected by secp256k1 (its value is never printed)`);
}
// Light scrypt cost: the file only lives for the duration of the run, in a private folder.
const json = await wallet.encrypt(password, { scrypt: { N: 1 << 13 } });
writeFileSync(out, json, { mode: 0o600 });
process.stdout.write(`${wallet.address}\n`);
