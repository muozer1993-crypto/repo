const pkg = require('./package.json');

module.exports = {
  ...pkg.jest,
  rootDir: __dirname,
  testMatch: ['**/__probe__/**/*.test.[jt]s?(x)'],
  // everything under node_modules is transformed: the router's own build pulls ESM-only packages
  transformIgnorePatterns: [
    '/node_modules/react-native-reanimated/plugin/',
    '/node_modules/@react-native/babel-preset/',
    '/node_modules/@babel/',
    '/node_modules/babel-',
    '/node_modules/regenerator-runtime/',
    '/node_modules/core-js',
  ],
};
