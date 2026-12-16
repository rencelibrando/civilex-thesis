import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectImageContentType,
  isSafeExternalRedirectUrl,
  pickAvatarCandidates,
  resolveAvatarExtension,
  rewriteToPublicUrl,
} from '../src/utils/avatarHelpers.js';

test('avatarHelpers: MIME detection, candidate ordering, and URL rewriting', async (t) => {
  await t.test('detectImageContentType overrides application/octet-stream using magic bytes and extension', () => {
    const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const jpgBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const webpBuf = Buffer.from('RIFF\x00\x00\x00\x00WEBP');
    const gifBuf = Buffer.from('GIF89a\x00\x00\x00\x00\x00\x00');

    assert.equal(detectImageContentType(pngBuf, 'avatar.bin', 'application/octet-stream'), 'image/png');
    assert.equal(detectImageContentType(jpgBuf, 'avatar.bin', 'application/octet-stream'), 'image/jpeg');
    assert.equal(detectImageContentType(webpBuf, 'avatar.bin', 'application/octet-stream'), 'image/webp');
    assert.equal(detectImageContentType(gifBuf, 'avatar.bin', 'application/octet-stream'), 'image/gif');
    assert.equal(detectImageContentType(Buffer.from('unknown'), 'avatar.jpg', 'application/octet-stream'), 'image/jpeg');
  });

  await t.test('resolveAvatarExtension picks normalized extension from mimetype or filename', () => {
    assert.equal(resolveAvatarExtension('photo.PNG', 'image/jpeg'), 'jpg');
    assert.equal(resolveAvatarExtension('photo.webp', ''), 'webp');
    assert.equal(resolveAvatarExtension('upload', 'application/octet-stream'), 'png');
  });

  await t.test('pickAvatarCandidates filters placeholders and prioritizes matching profile filename', () => {
    const files = [
      { id: '1', name: '.emptyFolderPlaceholder' },
      { id: null, name: 'subdir' },
      { id: '2', name: 'avatar.JPG' },
      { id: '3', name: 'avatar.png' },
    ];
    const ordered = pickAvatarCandidates(
      files,
      'https://civilex-supa.vectraforge.online/storage/v1/object/public/avatars/u1/avatar.png?t=123'
    );
    assert.deepEqual(ordered.map((f) => f.name), ['avatar.png', 'avatar.JPG']);
  });

  await t.test('rewriteToPublicUrl rewrites localhost and internal kong origins to public URL', () => {
    assert.equal(
      rewriteToPublicUrl(
        'http://civilex-supabase-kong:8000/storage/v1/object/public/avatars/u1/avatar.png?t=1',
        'https://civilex-supa.vectraforge.online',
        'http://civilex-supabase-kong:8000'
      ),
      'https://civilex-supa.vectraforge.online/storage/v1/object/public/avatars/u1/avatar.png?t=1'
    );
  });

  await t.test('isSafeExternalRedirectUrl blocks internal hosts and failed storage avatar paths', () => {
    assert.equal(
      isSafeExternalRedirectUrl('http://civilex-supabase-kong:8000/storage/v1/object/public/avatars/u1/avatar.png'),
      false
    );
    assert.equal(
      isSafeExternalRedirectUrl('https://civilex-supa.vectraforge.online/storage/v1/object/public/avatars/u1/avatar.png'),
      false
    );
    assert.equal(
      isSafeExternalRedirectUrl('https://lh3.googleusercontent.com/a/example-photo'),
      true
    );
  });
});
