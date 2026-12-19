import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addQqAllowedUser,
  qqAllowedUsersError,
  removeQqAllowedUser,
} from "../packages/contracts/qq.ts";

test("QQ whitelist editor helpers add, validate and remove openids", () => {
  const empty = { users: [] as string[], error: undefined as string | undefined };
  const added = addQqAllowedUser(empty.users, "  Openid_One  ");
  assert.deepEqual(added.users, ["Openid_One"]);
  assert.equal(added.error, undefined);
  const duplicate = addQqAllowedUser(added.users, "Openid_One");
  assert.deepEqual(duplicate.users, ["Openid_One"]);
  assert.match(duplicate.error || "", /重复/);
  const blank = addQqAllowedUser(added.users, "   ");
  assert.deepEqual(blank.users, ["Openid_One"]);
  assert.match(blank.error || "", /不能为空/);
  const invalid = addQqAllowedUser(added.users, "bad openid");
  assert.deepEqual(invalid.users, ["Openid_One"]);
  assert.match(invalid.error || "", /格式无效/);
  const second = addQqAllowedUser(added.users, "Openid-Two");
  assert.deepEqual(second.users, ["Openid_One", "Openid-Two"]);
  assert.deepEqual(removeQqAllowedUser(second.users, 0), ["Openid-Two"]);
  assert.match(qqAllowedUsersError(["A", "A"]) || "", /重复/);
  assert.match(qqAllowedUsersError([" "]) || "", /不能为空/);
  assert.match(qqAllowedUsersError(["x".repeat(129)]) || "", /格式无效/);
  assert.equal(qqAllowedUsersError(["Openid_One", "Openid-Two"]), null);
});
