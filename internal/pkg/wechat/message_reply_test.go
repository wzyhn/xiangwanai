package wechat

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestEncryptedMessageReplyMatchesOfficialSecureModeExample(t *testing.T) {
	const key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
	const appID = "wxba5fad812f8e6fb9"
	const ciphertext = "ELGduP2YcVatjqIS+eZbp80MNLoAUWvzzyJxgGzxZO/5sAvd070Bs6qrLARC9nVHm48Y4hyRbtzve1L32tmxSQ=="
	reply, err := encryptMessageReply(key, appID, "AAAAA", "415670741", time.Unix(1713424427, 0),
		[]byte(`{"demo_resp":"good luck"}`), strings.NewReader("707722b803182950"))
	if err != nil {
		t.Fatal(err)
	}
	if reply.Encrypt != ciphertext {
		t.Fatalf("synthetic example ciphertext differs: got %q", reply.Encrypt)
	}
	if reply.MsgSignature != "1b9339964ed2e271e7c7b6ff2b0ef902fc94dea1" || reply.Timestamp != 1713424427 || reply.Nonce != "415670741" {
		t.Fatalf("synthetic example signature differs: got %q at %d nonce %q", reply.MsgSignature, reply.Timestamp, reply.Nonce)
	}
}

func TestEncryptedMessageReplyPreservesBothPlaintextFormatsAndFreshRandomness(t *testing.T) {
	const key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
	const appID = "synthetic-recipient"
	for _, plain := range []string{
		`{"result_code":0,"result_info":"建议退款","evidence":"synthetic-audit-reference"}`,
		`<xml><result_code>0</result_code><result_info>建议退款</result_info><evidence>synthetic-audit-reference</evidence></xml>`,
	} {
		first, err := EncryptMessageReply(key, appID, "synthetic-token", "synthetic-nonce", time.Now(), []byte(plain))
		if err != nil {
			t.Fatal(err)
		}
		second, err := EncryptMessageReply(key, appID, "synthetic-token", "synthetic-nonce", time.Now(), []byte(plain))
		if err != nil || first.Encrypt == second.Encrypt {
			t.Fatal("reply encryption did not use independent cryptographic randomness", err)
		}
		decoded, err := DecryptMessageJSON(key, appID, first.Encrypt)
		if err != nil || !bytes.Equal(decoded, []byte(plain)) || !VerifyMessageSignature("synthetic-token", first.MsgSignature, strconv.FormatInt(first.Timestamp, 10), first.Nonce, first.Encrypt) {
			t.Fatal("encrypted response lost its exact message or signature", err)
		}
		if _, err := DecryptMessageJSON(key, "other-recipient", first.Encrypt); err == nil {
			t.Fatal("reply plaintext was accepted for a different AppID")
		}
		jsonEnvelope, err := json.Marshal(first)
		if err != nil {
			t.Fatal(err)
		}
		var fields map[string]json.RawMessage
		if json.Unmarshal(jsonEnvelope, &fields) != nil || len(fields) != 4 || fields["TimeStamp"] == nil {
			t.Fatal("JSON reply envelope differs from the documented four-field format")
		}
		xmlEnvelope, err := xml.Marshal(first)
		if err != nil || !bytes.HasPrefix(xmlEnvelope, []byte("<xml>")) || !bytes.Contains(xmlEnvelope, []byte("<MsgSignature>")) {
			t.Fatal("XML reply envelope has an incorrect root or signature field", err)
		}
	}
}

func TestEncryptedMessageReplyRejectsInvalidInputAndRandomnessFailure(t *testing.T) {
	const key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
	for _, candidate := range []struct {
		key   string
		appID string
		token string
		nonce string
		now   time.Time
		body  []byte
	}{
		{"invalid", "app", "token", "nonce", time.Now(), []byte("reply")},
		{key, "", "token", "nonce", time.Now(), []byte("reply")},
		{key, "app\x00value", "token", "nonce", time.Now(), []byte("reply")},
		{key, "app", " token ", "nonce", time.Now(), []byte("reply")},
		{key, "app", "token", " nonce ", time.Now(), []byte("reply")},
		{key, "app", "token", strings.Repeat("n", 129), time.Now(), []byte("reply")},
		{key, "app", "token", "nonce", time.Time{}, []byte("reply")},
		{key, "app", "token", "nonce", time.Now(), nil},
		{key, "app", "token", "nonce", time.Now(), make([]byte, 1<<20+1)},
	} {
		if _, err := EncryptMessageReply(candidate.key, candidate.appID, candidate.token, candidate.nonce, candidate.now, candidate.body); err == nil {
			t.Fatal("invalid secure reply parameters were accepted")
		}
	}
	if _, err := encryptMessageReply(key, "app", "token", "nonce", time.Now(), []byte("reply"), strings.NewReader("short")); err == nil {
		t.Fatal("reply encryption silently continued after insufficient randomness")
	}
}
