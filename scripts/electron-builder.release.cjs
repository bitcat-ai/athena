const signed = require('./electron-builder.signed.cjs');

// electron-builder otherwise silently skips notarization when credentials are missing.
// Keep credentials in Keychain; only the profile name belongs in the environment.
if (!process.env.APPLE_KEYCHAIN_PROFILE) {
  throw new Error(
    'Set APPLE_KEYCHAIN_PROFILE to a notarytool Keychain profile before packaging a release.',
  );
}

module.exports = {
  ...signed,
  directories: { ...signed.directories, output: 'release/v${version}/notarized' },
  extraResources: [{ from: '.runtime/bundled-agent-browser/agent-browser-darwin-arm64', to: 'agent-browser/agent-browser-darwin-arm64' }],
  mac: { ...signed.mac, notarize: true },
  dmg: { sign: true },
};
