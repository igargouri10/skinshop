import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const compiled = await readFile(new URL('src/SkinShop.Api/wwwroot/i18n.js', root), 'utf8');
const { dictionaries, formatMoney, translate } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const html = await readFile(new URL('src/SkinShop.Api/wwwroot/index.html', root), 'utf8');
const actionHtml = await readFile(new URL('src/SkinShop.Api/wwwroot/account-action.html', root), 'utf8');
const trackingHtml = await readFile(new URL('src/SkinShop.Api/wwwroot/order-tracking.html', root), 'utf8');
const fulfillmentCompiled = (await readFile(new URL('src/SkinShop.Api/wwwroot/fulfillment-view.js', root), 'utf8')).replace('./i18n.js', `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const { fulfillmentText } = await import(`data:text/javascript;base64,${Buffer.from(fulfillmentCompiled).toString('base64')}`);
const adminCompiled = await readFile(new URL('src/SkinShop.Api/wwwroot/admin-i18n.js', root), 'utf8');
// Export the existing private dictionaries only inside this in-memory test module.
const adminModule = `${adminCompiled}\nexport { dictionaries as adminDictionaries };`;
const { adminDictionaries, adminLanguages, adminTranslate, isAdminLanguage } = await import(`data:text/javascript;base64,${Buffer.from(adminModule).toString('base64')}`);
const adminHtml = await readFile(new URL('src/SkinShop.Api/wwwroot/admin/index.html', root), 'utf8');
let passed = 0;
function check(name, action) { action(); passed++; console.log(`PASS ${name}`); }
check('tracking and customer approval bindings cover French Arabic and English', () => {
  const bindings = [...trackingHtml.matchAll(/data-track="(\w+)"/g)].map(match => match[1]);
  assert.ok(bindings.length >= 10);
  for (const language of ['fr', 'ar', 'en']) for (const key of bindings) assert.ok(fulfillmentText(language, key)?.trim());
});
check('every HTML translation binding has a complete localized value', () => {
  const bindings = [...html.matchAll(/data-i18n(?:-aria|-placeholder|-content)?="(\w+)"/g)].map(match => match[1]);
  assert.ok(bindings.length > 60);
  for (const dictionary of Object.values(dictionaries)) {
    for (const key of bindings) assert.ok(dictionary[key]?.trim(), `Missing HTML translation: ${key}`);
  }
});
check('translations preserve interpolation parameters across all languages', () => {
  const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const [key, french] of Object.entries(dictionaries.fr)) {
    for (const language of ['ar', 'en']) {
      assert.deepEqual(placeholders(dictionaries[language][key]), placeholders(french), `${language}.${key}`);
    }
  }
});
check('account action page has complete French Arabic and English bindings', () => {
  const bindings = [...actionHtml.matchAll(/data-i18n(?:-aria|-placeholder|-content)?="(\w+)"/g)].map(match => match[1]);
  assert.ok(bindings.length >= 5);
  assert.match(actionHtml, /<html\b[^>]*\blang="fr"/);
  for (const dictionary of Object.values(dictionaries)) {
    for (const key of bindings) assert.ok(dictionary[key]?.trim(), `Missing account action translation: ${key}`);
  }
});
check('TND display preserves three millime digits and quote interpolation', () => {
  assert.match(formatMoney(9500, 'fr'), /^9,500\sTND$/u);
  assert.match(formatMoney(9500, 'en'), /^9\.500\sTND$/u);
  for (const language of ['fr', 'ar', 'en']) {
    assert.match(formatMoney(10001, language), /^10[.,]001\sTND$/u);
    const amount = `\u2066${formatMoney(10000, language)}\u2069`;
    const error = translate(language, 'minimumError', { amount });
    assert.ok(error.includes(amount));
    assert.doesNotMatch(error, /\{\w+\}/);
  }
});
check('admin languages cover every message and static binding with matching interpolation', () => {
  assert.deepEqual(adminLanguages, ['fr', 'ar', 'en']);
  assert.match(adminHtml, /<html\b[^>]*\blang="fr"[^>]*\bdir="ltr"/);
  const bindings = [...adminHtml.matchAll(/data-i18n(?:-aria|-placeholder|-content)?="(\w+)"/g)].map(match => match[1]);
  assert.ok(bindings.length > 20);
  const frenchKeys = Object.keys(adminDictionaries.fr).sort();
  assert.ok(frenchKeys.length > 100);
  const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const language of adminLanguages) {
    assert.equal(isAdminLanguage(language), true);
    const dictionary = adminDictionaries[language];
    assert.deepEqual(Object.keys(dictionary).sort(), frenchKeys, `Admin key coverage: ${language}`);
    for (const key of frenchKeys) {
      assert.ok(typeof dictionary[key] === 'string' && dictionary[key].trim(), `Empty admin translation: ${language}.${key}`);
      const parameters = placeholders(adminDictionaries.fr[key]);
      assert.deepEqual(placeholders(dictionary[key]), parameters, `Admin interpolation parameters: ${language}.${key}`);
      const values = Object.fromEntries(parameters.map(name => [name, `VALUE_${name}`]));
      const translated = adminTranslate(language, key, values);
      for (const value of Object.values(values)) assert.ok(translated.includes(value), `Admin interpolation value: ${language}.${key}`);
      assert.doesNotMatch(translated, /\{\w+\}/, `Unresolved admin parameter: ${language}.${key}`);
    }
    for (const key of bindings) assert.ok(dictionary[key]?.trim(), `Missing admin HTML translation: ${language}.${key}`);
  }
  for (const invalid of ['de', '', null, undefined, 1]) assert.equal(isAdminLanguage(invalid), false);
});
console.log(`${passed} localization smoke checks passed.`);
