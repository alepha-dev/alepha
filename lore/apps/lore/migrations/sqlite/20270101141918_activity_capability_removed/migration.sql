-- Custom SQL migration file, put your code below! --
-- The `activity` capability is gone (#Q6830): the Activity page always exists.
-- Its rows go with it, because a stored key the schema no longer knows fails
-- to decode, and with it every read of the project's capabilities.
DELETE FROM `project_capabilities` WHERE `key` = 'activity';
