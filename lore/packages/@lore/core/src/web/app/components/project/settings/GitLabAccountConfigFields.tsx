import { Control } from "@alepha/ui/form";
import { useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { AccountProviderConfigFieldsProps } from "../../../registries/AccountProviderUiRegistry.ts";

/**
 * A GitLab account's fields (#Q4972): the instance's address, gitlab.com
 * when left empty, and the kind of token pasted. A group or personal token
 * reaches every project it sees, so lending one lends them all: the field
 * says so as soon as one is picked.
 */
export type GitLabAccountConfigFieldsProps = AccountProviderConfigFieldsProps;

const GitLabAccountConfigFields = (props: GitLabAccountConfigFieldsProps) => {
  const { tr } = useI18n();
  const values = useFormValues(props.form as never) as {
    tokenScope?: string;
  };
  const wide =
    values.tokenScope === "group" || values.tokenScope === "personal";
  return (
    <>
      <Control
        input={props.form.input.baseUrl}
        label={tr("accounts.gitlab.baseUrl")}
        description={tr("accounts.gitlab.baseUrl.hint")}
        disabled={props.busy}
        inputProps={{ "data-testid": "account-add-base-url" }}
      />
      <Control
        segmented
        input={props.form.input.tokenScope}
        label={tr("accounts.gitlab.tokenScope")}
        description={
          wide
            ? tr("accounts.gitlab.tokenScope.wide")
            : tr("accounts.gitlab.tokenScope.hint")
        }
        disabled={props.busy}
        items={["project", "group", "personal"].map((value) => ({
          value,
          label: tr(`accounts.gitlab.tokenScope.${value}` as never),
        }))}
      />
    </>
  );
};

export default GitLabAccountConfigFields;
