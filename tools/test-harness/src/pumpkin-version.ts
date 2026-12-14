/**
 * The Pumpkin release that integration tests run against. Keep it aligned with the WIT pin in
 * `tools/pumpkin-api/wit.lock.json` and the API version in `tools/pumpkin-api/package.json`, because
 * the server's plugin ABI must match them.
 */
export const PUMPKIN_RELEASE = '0.3.0+26.4-26.70';

/**
 * SHA-256 of each `PUMPKIN_RELEASE` server binary, keyed by asset name and copied from the release's
 * `checksums.sha256`. Update it together with `PUMPKIN_RELEASE`; a stale entry fails the download with
 * a checksum mismatch.
 */
export const PUMPKIN_RELEASE_SHA256: Readonly<Record<string, string>> = {
    'pumpkin-ARM64-Linux': 'efc452c70f00671ea88db0ebb44d357ed977217578fd5500c4ceb9b56d81f155',
    'pumpkin-ARM64-Windows.exe': 'c9cda62736b3d4a3e99f0f7a048dde1f44c67ee0c2072fb344eca20442329172',
    'pumpkin-ARM64-macOS': 'ba76f70e864276bd841d472d328af48af127dfbf22448253d1733726a3d40844',
    'pumpkin-X64-Linux': '2faa9a85fe88d8d11769e2d9fd470ca16a649e9d96ca4efbc4be7f8ca9751739',
    'pumpkin-X64-Windows.exe': 'ad006e79c42ce080fab60cf88704b7a740981d85ad6c57e56ba91a7e26d022d2',
};
