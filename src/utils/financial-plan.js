"use strict";

// The form saves these titles in the language the creator's UI was set to.
const FIELD_BY_TITLE = {
  Gesamtinvestition: "investment",
  "Total Investment": "investment",
  "Fördermittel": "funding",
  Grants: "funding",
  Eigenmittel: "ownFunds",
  "Own Funds": "ownFunds",
  Drittmittel: "thirdPartyFunds",
  "Third Party Funds": "thirdPartyFunds",
};

// German format: dot = thousands separator, comma = decimals.
function parseAmount(value) {
  if (!value) return 0;
  return parseFloat(String(value).replace(/\./g, "").replace(",", ".")) || 0;
}

function planSums(financialPlan) {
  const sums = { investment: 0, funding: 0, ownFunds: 0, thirdPartyFunds: 0 };
  for (const { title, value } of financialPlan?.costAndFinance || []) {
    const field = FIELD_BY_TITLE[title];
    if (field) sums[field] += parseAmount(value);
  }
  return sums;
}

module.exports = { parseAmount, planSums };
