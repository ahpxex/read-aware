/**
 * A certificate chain shaped like the App Store's (root, marked intermediate,
 * marked leaf), made with OpenSSL for these tests and valid until 2120, plus a
 * leaf of the same chain without the App Store marker. The keys sign test
 * transactions and nothing else.
 */
import { createHash } from "node:crypto";

type Signer = { chain: string[]; privateKey: string };

const ROOT =
  "MIIBcTCCARigAwIBAgIUNvvtVSYpwvmDds5nx26NAUwFnBIwCgYIKoZIzj0EAwIwHjEcMBoGA1UEAwwTVGVzdCBBcHAgU3RvcmUgUm9vdDAgFw0yMDAxMDEwMDAwMDBaGA8yMTIwMDEwMTAwMDAwMFowHjEcMBoGA1UEAwwTVGVzdCBBcHAgU3RvcmUgUm9vdDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABCCvWYWt5ilSu8Hh8NF4dCci/phuqGbGUT0J4Y/Z1utB697TCyrss8g17FC9ipuA30iJr2Vx7S3dkUqjrPAQ9+6jMjAwMB0GA1UdDgQWBBSw6km9myYjzfMJ7PopMWAiVHAYmjAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0cAMEQCIBtwyJpyDvbuqsw9kf2pqXlAXyQDtQFRhILehZo1RzswAiApbN4GtbQ8f3vKad6fgpjwgMLKg8GcMa6nqVlyR7SO1Q==";
const INTERMEDIATE =
  "MIIBWzCCAQCgAwIBAgIUWmMKFCqslKKYBdzLJvHf2fxlc7UwCgYIKoZIzj0EAwIwHjEcMBoGA1UEAwwTVGVzdCBBcHAgU3RvcmUgUm9vdDAgFw0yMDAxMDEwMDAwMDBaGA8yMTIwMDEwMTAwMDAwMFowEzERMA8GA1UEAwwIVGVzdCBpbnQwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAASJesrYNqquqOUEBtjyNmz4IxbSM366fyzyV2/xshjOVyjG426JV/wK/gmKcAv3jRIldnLKJaWkLI2abDKASFfyoyUwIzAPBgNVHRMBAf8EBTADAQH/MBAGCiqGSIb3Y2QGAgEEAgUAMAoGCCqGSM49BAMCA0kAMEYCIQDked22JQjaIK88mqgj3fmipG30jvyCVH7e56HqgdjvKwIhAM+Bt7f8dmk/gPbeIVLCJLbUzhluHwfmzIty3y9FsIrE";

export const TEST_ROOT_SHA256 = createHash("sha256").update(Buffer.from(ROOT, "base64")).digest("hex");

export const appStoreSigner: Signer = {
  chain: [
    "MIIBPjCB5aADAgECAhRoWM24joobhBRvGf1f98pGUi0CIDAKBggqhkjOPQQDAjATMREwDwYDVQQDDAhUZXN0IGludDAgFw0yMDAxMDEwMDAwMDBaGA8yMTIwMDEwMTAwMDAwMFowFDESMBAGA1UEAwwJVGVzdCBsZWFmMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEz1QHDKxs41tpT5P1r3U6Z8pMMSWdzDymQrjA3ANn8HAnCcokde1UzTw7PWq3ZycB6iu9/wLi6/iBulxj3Q/JOaMUMBIwEAYKKoZIhvdjZAYLAQQCBQAwCgYIKoZIzj0EAwIDSAAwRQIgM/1AAAA32Adb5oq98bZuhZyTQY57NzLVIJj7SzRaBiQCIQC5H9LPTtSGP40Ia8AyvkG/Pm1j9O4p+KZrLN90S9sdrA==",
    INTERMEDIATE,
    ROOT,
  ],
  privateKey:
    "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg2TlGr7BXAeAWYXzeM65/MLnVQJJCENLfkajIV153F32hRANCAATPVAcMrGzjW2lPk/WvdTpnykwxJZ3MPKZCuMDcA2fwcCcJyiR17VTNPDs9ardnJwHqK73/AuLr+IG6XGPdD8k5",
};

/** Issued by the same authority for something else. */
export const unmarkedSigner: Signer = {
  chain: [
    "MIIBPzCB5aADAgECAhRoWM24joobhBRvGf1f98pGUi0CITAKBggqhkjOPQQDAjATMREwDwYDVQQDDAhUZXN0IGludDAgFw0yMDAxMDEwMDAwMDBaGA8yMTIwMDEwMTAwMDAwMFowFTETMBEGA1UEAwwKVGVzdCBwbGFpbjBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABHxoxU0R23w8BlY9t14/nKoxNRdPoZx0E6Nhd/ZgVYkfAIArGVzLZ/uJqBCguxKRZ4AOcK5RGxh8K1f2PdLs29ijEzARMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDSQAwRgIhAOrilIrk1bpyPlnKz39N5CcF+LH3eS/cEPtJ+Yl5qiznAiEA8jIEs0McH7Wkv+VGNssX+ONyV/qFqSVx4PiMd9gDQnQ=",
    INTERMEDIATE,
    ROOT,
  ],
  privateKey:
    "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgaqs229QMQyLh8+DjXmIBBJFTRq7v/2iFjDezt6k1l2qhRANCAAR8aMVNEdt8PAZWPbdeP5yqMTUXT6GcdBOjYXf2YFWJHwCAKxlcy2f7iagQoLsSkWeADnCuURsYfCtX9j3S7NvY",
};

const base64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** `payload` signed as the App Store signs its documents: a compact ES256 JWS with its chain. */
export async function signedByAppStore(payload: object, signer: Signer = appStoreSigner): Promise<string> {
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Buffer.from(signer.privateKey, "base64"),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const encode = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));
  const input = `${encode({ alg: "ES256", x5c: signer.chain })}.${encode(payload)}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(input));
  return `${input}.${base64Url(new Uint8Array(signature))}`;
}
