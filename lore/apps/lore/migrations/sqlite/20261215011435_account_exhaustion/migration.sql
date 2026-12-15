-- An agent account out of credit (#Q5162): one nullable column, additive.
ALTER TABLE `accounts` ADD `exhaustion` text;
