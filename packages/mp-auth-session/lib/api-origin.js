"use strict";

// Works in the mini-program runtime without relying on a global URL polyfill.
// Deployment inputs are HTTPS DNS/IPv4 origins; routes belong to API adapters.
function normalizeApiOrigin(value) {
  if (typeof value !== "string") throw new Error("Invalid HTTPS API origin");
  const match = /^https:\/\/([a-z0-9.-]+)(?::([0-9]{1,5}))?\/?$/i.exec(value.trim());
  if (!match) throw new Error("Invalid HTTPS API origin");
  const host = match[1].toLowerCase();
  if (
    host.length > 253 ||
    host.split(".").some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  ) {
    throw new Error("Invalid HTTPS API origin");
  }
  const port = match[2] ? Number(match[2]) : 443;
  if (port < 1 || port > 65535) throw new Error("Invalid HTTPS API origin");
  return "https://" + host + (port === 443 ? "" : ":" + port);
}

module.exports = { normalizeApiOrigin };
