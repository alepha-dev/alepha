import { AuthLogin } from "@alepha/ui/auth";
import type { RealmConfig } from "alepha/api/users";

import LegalLinks from "../legal/LegalLinks.tsx";
import PageHeader from "../shared/header/PageHeader.tsx";
import AuthBrand from "./AuthBrand.tsx";
import AuthFrame from "./AuthFrame.tsx";

export interface AuthLoginPageProps {
  realmConfig: RealmConfig;
}

const AuthLoginPage = (props: AuthLoginPageProps) => {
  return (
    <>
      <PageHeader />
      <AuthFrame footer={<LegalLinks className="justify-center pb-6" />}>
        <AuthLogin realmConfig={props.realmConfig} logo={<AuthBrand />} />
      </AuthFrame>
    </>
  );
};

export default AuthLoginPage;
