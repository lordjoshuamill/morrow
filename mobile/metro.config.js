// The iPhone app shares Morrow's logic in ../src/lib with the Chrome extension and the Windows app,
// so Metro watches the whole repository but takes packages only from mobile/node_modules.
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const root = path.resolve(__dirname, '..');
const config = getDefaultConfig(__dirname);
config.watchFolders = [path.join(root, 'src')];
config.resolver.nodeModulesPaths = [path.join(__dirname, 'node_modules')];
module.exports = config;
