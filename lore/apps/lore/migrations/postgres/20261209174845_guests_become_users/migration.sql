-- No guest role any more (#Q4835): every account is a `user`. The accounts
-- registered while #E195 stored no role (2026-12-07 to 2026-12-09) hold `{}`;
-- a session token adds the default role on its own, but the code that builds
-- a token from stored roles (notification recipients, host job keys) does
-- not, so they get `user` stored, as every account registered before had.
UPDATE "users" SET "roles" = ARRAY['user']::text[] WHERE cardinality("roles") = 0;
