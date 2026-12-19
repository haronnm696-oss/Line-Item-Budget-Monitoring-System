// Chunk groups for the production build (vite.config.js ->
// build.rolldownOptions.output.codeSplitting.groups). A higher priority wins
// when a module matches several groups. `[\\/]` matches both path separators
// (Windows builds).
//
// - vendor-react: react, react-dom and scheduler (every page needs them).
// - vendor-router: react-router and its helpers.
// - vendor: every other package (axios, …). There is no chart library:
//   the charts are hand-made SVG in the page code.
// The pages are split by React.lazy (src/routes/pages.js) into one chunk per
// role (src/routes/groups/*.js), with code two groups share in common chunks.

export const chunkGroups = [
  { name: 'vendor-react', test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 30 },
  { name: 'vendor-router', test: /[\\/]node_modules[\\/](react-router|react-router-dom|cookie|set-cookie-parser)[\\/]/, priority: 30 },
  { name: 'vendor', test: /[\\/]node_modules[\\/]/, priority: 20 },
];
