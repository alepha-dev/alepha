-- Quest Flow only (#Q5781, #E246): the last of three migrations dropping the
-- pull request tables, once their children went in the first two.
-- alepha-allow-drop-table: Lore no longer tracks forge pull requests (#Q5778, #E246); its children went in the previous migrations, so it is a leaf now, and quests keep their own pull request history as JSON.
DROP TABLE "pull_requests";