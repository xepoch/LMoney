/**
 * L Money — Client-Side Vault Encryption (Web Crypto API)
 * AES-256-GCM authenticated encryption with PBKDF2-SHA256 key derivation.
 * Zero external dependencies; runs 100% locally in the user's browser.
 */
(function (global) {
  'use strict';

  const VAULT_MAGIC = 'LMONEY_VAULT_V1';
  const PBKDF2_ITERATIONS = 210000;
  const SALT_BYTES = 16;
  const IV_BYTES = 12;

  function toBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function fromBase64(b64) {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }

  async function deriveKey(passphrase, salt, usage) {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      enc.encode(passphrase),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt,
        iterations: PBKDF2_ITERATIONS,
        hash: 'SHA-256'
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      [usage]
    );
  }

  async function encryptVault(payloadObj, passphrase) {
    if (!passphrase || passphrase.length < 4) {
      throw new Error('Passphrase must be at least 4 characters.');
    }
    if (!global.crypto || !global.crypto.subtle) {
      throw new Error('Web Crypto API is unavailable in this browser context (HTTPS or localhost required).');
    }

    const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const key = await deriveKey(passphrase, salt, 'encrypt');

    const plaintext = new TextEncoder().encode(JSON.stringify(payloadObj));
    const cipherBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      plaintext
    );

    const envelope = {
      magic: VAULT_MAGIC,
      kdf: 'PBKDF2-SHA256',
      iterations: PBKDF2_ITERATIONS,
      cipher: 'AES-256-GCM',
      createdAt: new Date().toISOString(),
      salt: toBase64(salt),
      iv: toBase64(iv),
      ciphertext: toBase64(new Uint8Array(cipherBuf))
    };

    return JSON.stringify(envelope, null, 2);
  }

  async function decryptVault(vaultText, passphrase) {
    if (!passphrase) {
      throw new Error('Please enter your vault passphrase.');
    }
    if (!global.crypto || !global.crypto.subtle) {
      throw new Error('Web Crypto API is unavailable in this browser context.');
    }

    let envelope;
    try {
      envelope = JSON.parse(vaultText);
    } catch (_) {
      throw new Error('Invalid .lmoney file: not valid JSON.');
    }

    if (!envelope || envelope.magic !== VAULT_MAGIC || !envelope.salt || !envelope.iv || !envelope.ciphertext) {
      throw new Error('Unrecognized .lmoney vault format.');
    }

    const salt = fromBase64(envelope.salt);
    const iv = fromBase64(envelope.iv);
    const ciphertext = fromBase64(envelope.ciphertext);
    const iterations = Number(envelope.iterations) || PBKDF2_ITERATIONS;

    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      enc.encode(passphrase),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );

    try {
      const plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv },
        key,
        ciphertext
      );
      const jsonStr = new TextDecoder().decode(plainBuf);
      return JSON.parse(jsonStr);
    } catch (_) {
      throw new Error('Wrong passphrase or corrupted vault file.');
    }
  }

  function isVaultText(text) {
    try {
      const parsed = JSON.parse(text);
      return Boolean(parsed && parsed.magic === VAULT_MAGIC && parsed.ciphertext);
    } catch (_) {
      return false;
    }
  }

  global.LMoneyCrypto = {
    VAULT_MAGIC,
    encryptVault,
    decryptVault,
    isVaultText
  };
})(window);
