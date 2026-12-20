package wechat

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/xml"
	"errors"
	"io"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// EncryptedMessageReply follows the secure-mode server reply envelope. XMLName
// supplies the XML root and is excluded from the JSON representation.
type EncryptedMessageReply struct {
	XMLName      xml.Name `json:"-" xml:"xml"`
	Encrypt      string   `json:"Encrypt" xml:"Encrypt"`
	MsgSignature string   `json:"MsgSignature" xml:"MsgSignature"`
	Timestamp    int64    `json:"TimeStamp" xml:"TimeStamp"`
	Nonce        string   `json:"Nonce" xml:"Nonce"`
}

// EncryptMessageReply encrypts the exact response bytes with fresh randomness.
// It accepts JSON or XML plaintext and binds the response to its AppID, current
// timestamp and the request nonce. The caller owns business authorization and
// durable audit completion before constructing a successful reply.
func EncryptMessageReply(encodingAESKey, appID, token, nonce string, now time.Time, message []byte) (EncryptedMessageReply, error) {
	return encryptMessageReply(encodingAESKey, appID, token, nonce, now, message, rand.Reader)
}

func encryptMessageReply(encodingAESKey, appID, token, nonce string, now time.Time, message []byte, entropy io.Reader) (EncryptedMessageReply, error) {
	invalid := errors.New("wechat message push invalid reply parameters")
	if len(message) == 0 || len(message) > 1<<20 || len(appID) == 0 || len(appID) > 128 ||
		!utf8.ValidString(appID) || strings.TrimSpace(appID) != appID || strings.ContainsFunc(appID, unicode.IsControl) ||
		strings.TrimSpace(token) == "" || token != strings.TrimSpace(token) ||
		len(nonce) == 0 || len(nonce) > 128 || !utf8.ValidString(nonce) ||
		nonce != strings.TrimSpace(nonce) || strings.ContainsFunc(nonce, unicode.IsControl) || now.IsZero() || now.Unix() < 1 || entropy == nil {
		return EncryptedMessageReply{}, invalid
	}
	key, err := messagePushAESKey(encodingAESKey)
	if err != nil {
		return EncryptedMessageReply{}, err
	}
	plain := make([]byte, 20, 20+len(message)+len(appID)+wechatPKCS7BlockSize)
	if _, err := io.ReadFull(entropy, plain[:16]); err != nil {
		return EncryptedMessageReply{}, errors.New("wechat message push reply randomness unavailable")
	}
	binary.BigEndian.PutUint32(plain[16:20], uint32(len(message)))
	plain = append(plain, message...)
	plain = append(plain, appID...)
	padding := wechatPKCS7BlockSize - len(plain)%wechatPKCS7BlockSize
	plain = append(plain, bytes.Repeat([]byte{byte(padding)}, padding)...)
	block, err := aes.NewCipher(key)
	if err != nil {
		return EncryptedMessageReply{}, err
	}
	ciphertext := make([]byte, len(plain))
	cipher.NewCBCEncrypter(block, key[:aes.BlockSize]).CryptBlocks(ciphertext, plain)
	reply := EncryptedMessageReply{
		Encrypt:   base64.StdEncoding.EncodeToString(ciphertext),
		Timestamp: now.Unix(),
		Nonce:     nonce,
	}
	reply.MsgSignature = wechatSignature(token, strconv.FormatInt(reply.Timestamp, 10), nonce, reply.Encrypt)
	return reply, nil
}
