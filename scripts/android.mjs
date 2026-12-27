// Builds the Android app: npm run android (release APK) or npm run android -- --test
// (debug build for a disposable shop at https://kulfi.test, see scripts/test-shop.mjs).
// Every page is packed inside the APK; only /api goes to the server.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
const test = process.argv.includes("--test");
const host = test ? "kulfi.test" : "app.kulfishop.workers.dev";
const mobile = path.resolve("apps/mobile"),
  android = path.join(mobile, "android");
const env = {
  ...process.env,
  KULFI_APP_HOST: host,
  VITE_PHONE: "1",
  ANDROID_HOME:
    process.env.ANDROID_HOME || path.join(homedir(), "Library/Android/sdk"),
};
const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, env, stdio: "inherit" });

run("npx", [
  ...["vite", "build", "apps/web"],
  ...["--outDir", path.join(mobile, "www"), "--emptyOutDir"],
]);

if (!test && !existsSync(path.join(android, "keystore.properties"))) {
  // Every update must be signed with this same key. Both files are git-ignored.
  const password = randomBytes(24).toString("hex");
  if (existsSync(path.join(android, "release.jks")))
    throw Error("release.jks exists but keystore.properties is missing");
  execFileSync(
    "keytool",
    [
      ...["-genkeypair", "-keystore", "release.jks", "-alias", "kulfi"],
      ...["-keyalg", "RSA", "-keysize", "3072", "-validity", "10950"],
      ...["-dname", "CN=Kulfi", "-storepass:env", "KEY_PASSWORD"],
    ],
    { cwd: android, env: { ...env, KEY_PASSWORD: password }, stdio: "inherit" },
  );
  writeFileSync(
    path.join(android, "keystore.properties"),
    `storeFile=release.jks\nstorePassword=${password}\nkeyAlias=kulfi\nkeyPassword=${password}\n`,
  );
  chmodSync(path.join(android, "keystore.properties"), 0o600);
  chmodSync(path.join(android, "release.jks"), 0o600);
  console.log("Created the signing key. Back up both files.");
}
const cert = path.join(android, "app/src/debug/res/raw/test_ca.pem");
const current = () =>
  existsSync(cert) &&
  execFileSync("openssl", ["x509", "-in", cert, "-noout", "-subject"], {
    encoding: "utf8",
  }).includes(host);
if (test && !current()) {
  // Android keeps the sign-in cookie only over https, so the test shop needs a
  // certificate. Only the debug build trusts it; key and certificate are ignored by git.
  mkdirSync(path.dirname(cert), { recursive: true });
  run("openssl", [
    ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365"],
    ...["-subj", "/CN=kulfi.test", "-addext", "subjectAltName=DNS:kulfi.test"],
    ...["-keyout", path.join(mobile, "test-shop.key"), "-out", cert],
  ]);
}
run("npx", ["cap", "sync", "android"], mobile);
run("./gradlew", [test ? "assembleDebug" : "assembleRelease", "-q"], android);
const type = test ? "debug" : "release";
const built = path.join(
  android,
  `app/build/outputs/apk/${type}/app-${type}.apk`,
);
mkdirSync("dist", { recursive: true });
const out = `dist/Kulfi${test ? "-test" : ""}.apk`;
copyFileSync(built, out);
console.log(out);
