import { test } from "node:test";
import assert from "node:assert/strict";
import { authKind, inputRole, siteOf, CREATE_LINK } from "../src/lib/autoapply/accounts-util.mjs";

test("siteOf drops www and keeps the host", () => {
  assert.equal(siteOf("https://www.Careers.Example.com/jobs/1?x=2"), "careers.example.com");
  assert.equal(siteOf("not a url"), "");
});

test("authKind tells sign-up, sign-in, email-first and normal pages apart", () => {
  assert.equal(authKind({ passwords: 2, emails: 1, otherInputs: 2, text: "Create your account", buttons: ["Create Account"] }), "signup");
  assert.equal(authKind({ passwords: 1, emails: 1, otherInputs: 0, text: "Sign in to apply\nForgot password?", buttons: ["Sign In", "Create an account"] }), "signin");
  assert.equal(authKind({ passwords: 1, emails: 1, otherInputs: 2, text: "Create an account\nPassword must contain 8 characters", buttons: ["Register"] }), "signup");
  assert.equal(authKind({ passwords: 0, emails: 1, otherInputs: 0, text: "Sign in or create an account", buttons: ["Continue"] }), "email-first");
  assert.equal(authKind({ passwords: 0, emails: 1, otherInputs: 6, text: "Apply for this job", buttons: ["Submit application"] }), "none");
});

test("inputRole reads what each account field is for", () => {
  assert.equal(inputRole({ type: "password", label: "Password" }), "password");
  assert.equal(inputRole({ type: "password", label: "Confirm Password" }), "password2");
  assert.equal(inputRole({ type: "email", label: "Email Address" }), "email");
  assert.equal(inputRole({ type: "text", label: "Re-enter email" }), "email2");
  assert.equal(inputRole({ type: "text", label: "First Name" }), "first");
  assert.equal(inputRole({ type: "text", label: "Last Name" }), "last");
  assert.equal(inputRole({ type: "checkbox", label: "I agree to the Terms and Privacy Policy" }), "terms");
  assert.equal(inputRole({ type: "text", label: "Username" }), "username");
});

test("CREATE_LINK matches create-account links, not apply buttons", () => {
  for (const t of ["Create an account", "Sign up", "Register", "New user? Register", "Don't have an account? Sign up"]) assert.ok(CREATE_LINK.test(t), t);
  for (const t of ["Apply now", "Sign in", "Submit application"]) assert.ok(!CREATE_LINK.test(t), t);
});
