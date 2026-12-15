import { test } from 'node:test'
import assert from 'node:assert/strict'
import { totp } from './totp.mjs'

// RFC 6238 appendix B vectors (SHA-1, 8 digits), key "12345678901234567890"
const key = Buffer.from('12345678901234567890')
test('matches the RFC 6238 test vectors', () => {
  for (const [t, code] of [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037']]) {
    assert.equal(totp('', t * 1000, 8, key), code)
  }
})
test('decodes base32 secrets', () => {
  // "12345678901234567890" in base32
  assert.equal(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59_000, 8), '94287082')
})
