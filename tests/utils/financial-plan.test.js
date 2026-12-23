"use strict";

const { parseAmount, planSums } = require("../../src/utils/financial-plan");

test.each([
  ["1.234.567,89", 1234567.89],
  ["0,00", 0],
  ["1200000", 1200000],
  ["50.000 €", 50000],
  ["", 0],
  [null, 0],
  [undefined, 0],
  ["auf Anfrage", 0],
])("%p is read as %p", (value, expected) => {
  expect(parseAmount(value)).toBe(expected);
});

const items = (...titles) => ({
  costAndFinance: titles.map((title, index) => ({ title, value: `${index + 1}.000,00` })),
});
const EXPECTED = { investment: 1000, funding: 2000, ownFunds: 3000, thirdPartyFunds: 4000 };

test("German and English titles are summed alike", () => {
  expect(planSums(items("Gesamtinvestition", "Fördermittel", "Eigenmittel", "Drittmittel"))).toEqual(EXPECTED);
  expect(planSums(items("Total Investment", "Grants", "Own Funds", "Third Party Funds"))).toEqual(EXPECTED);
});

test("unknown titles are ignored and a missing plan counts as zero", () => {
  const zero = { investment: 0, funding: 0, ownFunds: 0, thirdPartyFunds: 0 };
  expect(planSums(items("Sonstiges"))).toEqual(zero);
  expect(planSums(null)).toEqual(zero);
  expect(planSums({ costAndFinance: null })).toEqual(zero);
});

test.each(["de", "en"])("the titles the form saves in %s are all known", (language) => {
  const { totalInvestment, grants, ownFunds, thirdPartyFunds } = require(`../../${language}.json`).ProjectDashboard;
  expect(planSums(items(totalInvestment, grants, ownFunds, thirdPartyFunds))).toEqual(EXPECTED);
});
