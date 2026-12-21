package com.restaurant.pos;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/** Encrypts recoverable QR capabilities at rest; public lookups continue using only their hashes. */
@Component
public final class QrTokenCipher {
    private static final int NONCE_BYTES = 12;
    private final SecureRandom random = new SecureRandom();
    private final SecretKeySpec key;

    public QrTokenCipher(@Value("${app.qr-link-encryption-key:}") String secret) {
        try {
            byte[] material = secret == null || secret.getBytes(StandardCharsets.UTF_8).length < 32 ? null
                    : MessageDigest.getInstance("SHA-256").digest(("hearth-pos:qr-link:v1:" + secret).getBytes(StandardCharsets.UTF_8));
            this.key = material == null ? null : new SecretKeySpec(material, "AES");
        } catch (GeneralSecurityException ex) {
            throw new IllegalStateException("QR link encryption is unavailable.", ex);
        }
    }

    public boolean configured() { return key != null; }

    public byte[] encrypt(String token) {
        if (key == null) throw new ApiException(503, "Reprintable QR links require APP_QR_LINK_ENCRYPTION_KEY (at least 32 characters) or a valid APP_ONBOARDING_KEY.");
        byte[] nonce = new byte[NONCE_BYTES];
        random.nextBytes(nonce);
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, nonce));
            byte[] encrypted = cipher.doFinal(token.getBytes(StandardCharsets.UTF_8));
            return ByteBuffer.allocate(nonce.length + encrypted.length).put(nonce).put(encrypted).array();
        } catch (GeneralSecurityException ex) {
            throw new IllegalStateException("Could not protect the QR link.", ex);
        }
    }

    public String decrypt(byte[] stored) {
        if (key == null) throw new ApiException(503, "Reprintable QR links require APP_QR_LINK_ENCRYPTION_KEY (at least 32 characters) or a valid APP_ONBOARDING_KEY.");
        if (stored == null || stored.length <= NONCE_BYTES + 16) throw new ApiException(409, "This QR link cannot be reprinted. Create a replacement QR link.");
        byte[] nonce = Arrays.copyOfRange(stored, 0, NONCE_BYTES);
        byte[] encrypted = Arrays.copyOfRange(stored, NONCE_BYTES, stored.length);
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, nonce));
            return new String(cipher.doFinal(encrypted), StandardCharsets.UTF_8);
        } catch (GeneralSecurityException ex) {
            throw new ApiException(500, "Could not retrieve this QR link. Check the server encryption key.");
        }
    }
}
