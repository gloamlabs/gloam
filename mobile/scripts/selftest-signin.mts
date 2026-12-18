import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { emailCode, emailRequestGate } from '../src/auth/emailCode';
import { authMessage, WalletOpenError } from '../src/auth/types';

// The native app must install crypto before any router screen imports noble.
const read = (name: string) => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const entry = read(JSON.parse(read('package.json')).main);
assert.match(entry, /import '\.\/src\/auth\/polyfills';\s*import 'expo-router\/entry';/);
assert.match(read('src/auth/polyfills.native.ts'), /import 'react-native-get-random-values'/);

assert.equal(emailCode('', '０１２ ３-４５', 6, false), '012345');
assert.equal(emailCode('12', '12001234', 6, false), '001234');
assert.equal(emailCode('12', '10012342', 6, false), '001234');
assert.equal(emailCode('12', '00123412', 6, false), '001234');
assert.equal(emailCode('12', '654321', 6, false), '654321');
assert.equal(emailCode('', 'Code 12345 67', 6, false), '');
assert.equal(emailCode('', 'aB-19-zX', 6, true), 'aB19zX');

const gate = emailRequestGate();
assert.equal(gate.begin(), true);
assert.equal(gate.begin(), false);
gate.end();
assert.equal(gate.begin(), true);
gate.end();

const wrapped = (cause: unknown) => ({message: 'Failed to complete OTP', cause: {message: 'Failed to verify OTP', cause}});
assert.match(authMessage(wrapped({code: 'INVALID_OTP_CODE'})), /didn’t match/);
assert.match(authMessage(wrapped(new Error('OTP expired'))), /new code/);
assert.match(authMessage(wrapped(new Error('Network request failed'))), /connection/);
assert.match(authMessage(wrapped(new Error('crypto.getRandomValues must be defined'))), /secure sign-in/);
assert.match(authMessage(wrapped({code: 429})), /Too many/);
assert.match(authMessage(new WalletOpenError()), /Email verified/);
assert.equal(authMessage(wrapped(new Error('unclassified internal detail'))), 'Sign-in didn’t finish. Please try again.');
console.log('Sign-in checks passed for native startup, code entry, duplicate submits and nested errors.');
