import { setPriceFetch } from "../src/providers/price-pages.js";

// Tests never read the vendors' price pages from the web: a provider falls back to its own copy,
// and the price-page tests give their pages explicitly.
setPriceFetch(async (url) => {
  throw new Error(`no network in tests (${url})`);
});
