package oidc

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// These tests use discovery, a TLS token endpoint and JWKS. They exercise the
// production verifier rather than replacing it with a VerifiedIdentity fake.
func TestOIDCProtocolVerifiesCustomerCAAndRejectsInvalidTokens(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	wrongKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	var issuer string
	var mutex sync.Mutex
	consumed := map[string]bool{}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"issuer": issuer, "authorization_endpoint": issuer + "/authorize",
				"token_endpoint": issuer + "/token", "jwks_uri": issuer + "/keys",
				"id_token_signing_alg_values_supported": []string{"RS256"},
			})
		case "/keys":
			_ = json.NewEncoder(w).Encode(map[string]any{"keys": []any{map[string]any{
				"kty": "RSA", "alg": "RS256", "use": "sig", "kid": "customer-key",
				"n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()), "e": "AQAB",
			}}})
		case "/token":
			if err := r.ParseForm(); err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			clientID, secret, ok := r.BasicAuth()
			if !ok || clientID != "customer-admin" || secret != "isolated-secret" ||
				r.Form.Get("code_verifier") != "isolated-verifier" ||
				r.Form.Get("redirect_uri") != "https://admin.example.test/callback" {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = io.WriteString(w, `{"error":"invalid_grant"}`)
				return
			}
			code := r.Form.Get("code")
			mutex.Lock()
			used := consumed[code]
			consumed[code] = true
			mutex.Unlock()
			if used {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = io.WriteString(w, `{"error":"invalid_grant"}`)
				return
			}
			if code == "timeout" {
				<-r.Context().Done()
				return
			}
			claims := map[string]any{
				"iss": issuer, "sub": "operator-a", "aud": "customer-admin",
				"exp": time.Now().Add(time.Minute).Unix(), "iat": time.Now().Unix(),
				"nonce": "login-attempt-nonce", "acr": "urn:customer:mfa",
			}
			signingKey := key
			switch code {
			case "issuer":
				claims["iss"] = "https://other-idp.example.test"
			case "audience":
				claims["aud"] = "another-client"
			case "subject":
				claims["sub"] = ""
			case "expired":
				claims["exp"] = time.Now().Add(-time.Minute).Unix()
			case "nonce":
				delete(claims, "nonce")
			case "acr":
				claims["acr"] = "urn:customer:password-only"
			case "signature":
				signingKey = wrongKey
			}
			header, _ := json.Marshal(map[string]string{"alg": "RS256", "kid": "customer-key"})
			payload, _ := json.Marshal(claims)
			unsigned := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(payload)
			digest := sha256.Sum256([]byte(unsigned))
			signature, err := rsa.SignPKCS1v15(rand.Reader, signingKey, crypto.SHA256, digest[:])
			if err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			response := map[string]any{"access_token": "not-persisted-provider-token", "token_type": "Bearer", "expires_in": 60}
			if code != "missing-id-token" {
				response["id_token"] = unsigned + "." + base64.RawURLEncoding.EncodeToString(signature)
			}
			_ = json.NewEncoder(w).Encode(response)
		default:
			http.NotFound(w, r)
		}
	}))
	server.Config.ErrorLog = log.New(io.Discard, "", 0)
	defer server.Close()
	issuer = server.URL
	caPath := filepath.Join(t.TempDir(), "customer-ca.pem")
	if err := os.WriteFile(caPath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw}), 0o600); err != nil {
		t.Fatal(err)
	}
	config := Config{Issuer: issuer, ClientID: "customer-admin", ClientSecret: "isolated-secret", RedirectURL: "https://admin.example.test/callback", RequiredACR: "urn:customer:mfa", CAFile: caPath}
	client, err := New(context.Background(), config)
	if err != nil {
		t.Fatalf("trusted TLS discovery: %v", err)
	}
	t.Run("verified-token", func(t *testing.T) {
		identity, err := client.Exchange(context.Background(), "valid", "isolated-verifier")
		if err != nil || identity.Issuer != issuer || identity.Subject != "operator-a" || identity.Nonce != "login-attempt-nonce" || identity.ACR != config.RequiredACR {
			t.Fatalf("identity not verified: %+v, %v", identity, err)
		}
	})
	for _, code := range []string{"issuer", "audience", "subject", "expired", "nonce", "acr", "signature", "missing-id-token"} {
		t.Run("reject-"+code, func(t *testing.T) {
			identity, err := client.Exchange(context.Background(), code, "isolated-verifier")
			if !errors.Is(err, ErrOIDCIdentityRejected) || identity.Subject != "" {
				t.Fatalf("invalid token established an identity: %+v, %v", identity, err)
			}
		})
	}
	t.Run("reject-code-replay", func(t *testing.T) {
		if _, err := client.Exchange(context.Background(), "valid", "isolated-verifier"); !errors.Is(err, ErrOIDCIdentityRejected) {
			t.Fatalf("reused authorization code accepted: %v", err)
		}
	})
	t.Run("reject-wrong-pkce-verifier", func(t *testing.T) {
		if _, err := client.Exchange(context.Background(), "wrong-verifier", "different-verifier"); !errors.Is(err, ErrOIDCIdentityRejected) {
			t.Fatalf("incorrect verifier accepted: %v", err)
		}
	})
	t.Run("exchange-context-deadline", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
		defer cancel()
		if _, err := client.Exchange(ctx, "timeout", "isolated-verifier"); !errors.Is(err, ErrOIDCIdentityRejected) {
			t.Fatalf("incomplete token exchange established identity: %v", err)
		}
	})
	t.Run("reject-untrusted-tls", func(t *testing.T) {
		withoutCA := config
		withoutCA.CAFile = ""
		if _, err := New(context.Background(), withoutCA); !errors.Is(err, ErrOIDCDiscoveryUnavailable) {
			t.Fatalf("untrusted provider certificate accepted: %v", err)
		}
	})
}
