package com.workbench.service;

import com.workbench.config.AiProperties;
import org.junit.jupiter.api.Test;

import java.util.Base64;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

class AiKeyCryptoServiceTest {

    @Test
    void encryptAndDecryptRoundTripWithRandomIvAndAuthTagValidation() {
        AiProperties props = new AiProperties();
        props.setKeyEncryptionSecret("unit-test-encryption-secret-32-bytes!");
        AiKeyCryptoService crypto = new AiKeyCryptoService(props);

        String plain = "sk-proj-test-secret-key-3f9a";
        String cipher1 = crypto.encrypt(plain);
        String cipher2 = crypto.encrypt(plain);

        assertNotNull(cipher1);
        assertNotNull(cipher2);
        // 每次随机 12 字节 IV 确保密文不同
        assertNotEquals(cipher1, cipher2);
        assertEquals(plain, crypto.decrypt(cipher1));
        assertEquals(plain, crypto.decrypt(cipher2));

        // 篡改密文将触发 GCM AuthTag 校验失败
        byte[] rawCipher = Base64.getDecoder().decode(cipher1);
        rawCipher[rawCipher.length - 1] ^= 0x01;
        String tampered = Base64.getEncoder().encodeToString(rawCipher);
        assertThrows(IllegalStateException.class, () -> crypto.decrypt(tampered));

        // 使用不同密钥解密应失败
        AiProperties otherProps = new AiProperties();
        otherProps.setKeyEncryptionSecret("completely-different-secret");
        AiKeyCryptoService otherCrypto = new AiKeyCryptoService(otherProps);
        assertThrows(IllegalStateException.class, () -> otherCrypto.decrypt(cipher1));
    }

    @Test
    void maskKeyRetainsFirstThreeAndLastFourCharacters() {
        AiProperties props = new AiProperties();
        props.setKeyEncryptionSecret("unit-test-encryption-secret-32-bytes!");
        AiKeyCryptoService crypto = new AiKeyCryptoService(props);

        assertEquals("sk-****3f9a", crypto.maskKey("sk-abcdef1234563f9a"));
        assertEquals("mru****9900", crypto.maskKey("  mru_token_9900  "));
        assertEquals("a****", crypto.maskKey("abcde"));
        assertEquals("****", crypto.maskKey("ab"));
        assertNull(crypto.maskKey("   "));
        assertNull(crypto.maskKey(null));
    }
}
