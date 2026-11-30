import { describe, it, expect } from 'vitest'
import { BodyTooLargeError, fetchPublicText, isBlockedAddress, isPublicUrl, isSafePathSegment, readCappedBytes } from './http'

describe('http utils', () => {
  it('blocks private, loopback, link-local, CGNAT and mapped addresses', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.51', '169.254.169.254',
      '100.64.222.78', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', 'nonsense']) {
      expect(isBlockedAddress(a), a).toBe(true)
    }
    for (const a of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) expect(isBlockedAddress(a), a).toBe(false)
  })

  it('blocks IPv6 forms that embed an internal IPv4, and reserved IPv4 ranges', () => {
    for (const a of ['::7f00:1', '::127.0.0.1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::1', '2002:7f00:1::1',
      '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001:db8::1', '198.18.0.1', '198.19.255.255', '192.0.2.1']) {
      expect(isBlockedAddress(a), a).toBe(true)
    }
    for (const a of ['2001:4860:4860::8888', '198.17.255.255', '198.20.0.1']) expect(isBlockedAddress(a), a).toBe(false)
  })

  it('isPublicUrl rejects non-http schemes and private hosts', async () => {
    expect(await isPublicUrl(new URL('file:///etc/passwd'))).toBe(false)
    expect(await isPublicUrl(new URL('http://127.0.0.1:5432/'))).toBe(false)
    expect(await isPublicUrl(new URL('http://[::1]/'))).toBe(false)
    expect(await isPublicUrl(new URL('http://localhost/'))).toBe(false)
  })

  it('fetchPublicText refuses a private target without fetching', async () => {
    expect(await fetchPublicText('http://169.254.169.254/latest/meta-data', 1024, { timeoutMs: 1000 })).toBeNull()
  })

  it('isSafePathSegment rejects dot segments', () => {
    expect(isSafePathSegment('SR018')).toBe(true)
    expect(isSafePathSegment('fund.v2')).toBe(true)
    for (const s of ['', '.', '..']) expect(isSafePathSegment(s)).toBe(false)
  })

  it('readCappedBytes stops at the cap', async () => {
    expect((await readCappedBytes(new Response(new Uint8Array(1_000_000)).body!, 4096)).length).toBe(4096)
    expect((await readCappedBytes(new Response('abc').body!, 4096)).length).toBe(3)
    await expect(readCappedBytes(new Response(new Uint8Array(5000)).body!, 4096, { strict: true })).rejects.toThrow(BodyTooLargeError)
    expect((await readCappedBytes(new Response(new Uint8Array(4096)).body!, 4096, { strict: true })).length).toBe(4096)
  })
})
