function validateWebhookSecret(e) {
  var configured = APP_CONFIG.line.webhookSecret;
  if (!configured) {
    return true;
  }
  var incoming = e && e.parameter ? String(e.parameter.secret || "") : "";
  return configured === incoming;
}

function validateLineSignature(bodyString, lineSignature) {
  var secret = APP_CONFIG.line.channelSecret;
  if (!secret) {
    return true;
  }
  if (!lineSignature) {
    return false;
  }

  var signatureBytes = Utilities.computeHmacSha256Signature(bodyString, secret);
  var computed = Utilities.base64Encode(signatureBytes);
  return computed === lineSignature;
}

function verifyLiffToken(token) {
  if (!APP_CONFIG.auth.liffTokenVerifyEnabled) {
    return true;
  }
  return !!token;
}

function verifyChatAdminAccessToken_(token) {
  return verifyLineAccessToken_(token, "CHAT_ADMIN_LINE_LOGIN_CHANNEL_ID");
}

function verifyLineAccessToken_(token, channelProperty) {
  var accessToken = String(token || "").trim();
  if (!accessToken) return "";
  var channelId = APP_CONFIG.getRequired(channelProperty);
  if (!/^\d+$/.test(channelId)) throw new Error(channelProperty + " is invalid");

  var verification;
  try {
    verification = UrlFetchApp.fetch(
      "https://api.line.me/oauth2/v2.1/verify?access_token=" + encodeURIComponent(accessToken),
      { method: "get", muteHttpExceptions: true }
    );
  } catch (err) {
    throw new Error("LINE token verification request failed");
  }
  var verificationCode = verification.getResponseCode();
  if (verificationCode === 400 || verificationCode === 401) return "";
  if (verificationCode !== 200) throw new Error("LINE token verification failed: HTTP " + verificationCode);
  var tokenInfo = JSON.parse(verification.getContentText());
  if (String(tokenInfo.client_id || "") !== channelId || Number(tokenInfo.expires_in) <= 0 ||
      !isFinite(Number(tokenInfo.expires_in))) return "";

  var profile = UrlFetchApp.fetch("https://api.line.me/v2/profile", {
    method: "get",
    headers: { Authorization: "Bearer " + accessToken },
    muteHttpExceptions: true
  });
  var profileCode = profile.getResponseCode();
  if (profileCode === 401 || profileCode === 403) return "";
  if (profileCode !== 200) throw new Error("LINE profile lookup failed: HTTP " + profileCode);
  var userId = String(JSON.parse(profile.getContentText()).userId || "");
  return /^U[0-9a-fA-F]{32}$/.test(userId) ? userId : "";
}
