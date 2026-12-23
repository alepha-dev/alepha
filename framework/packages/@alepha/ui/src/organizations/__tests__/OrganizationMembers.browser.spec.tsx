import { fireEvent, render, waitFor, within } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { expectAccessible } from "alepha/testing/react";
import { afterEach, describe, expect, it } from "vitest";

import { DialogProvider } from "../../core/useDialog.tsx";
import { OrganizationMembers } from "../OrganizationMembers.tsx";

const ownerId = "00000000-0000-4000-8000-000000000001";
const memberId = "00000000-0000-4000-8000-000000000002";
const organizationId = "00000000-0000-4000-8000-000000000003";

class Links extends LinkProvider {
  public removed: Array<Record<string, unknown>> = [];
  public created: Array<Record<string, unknown>> = [];
  public assigned: Array<Record<string, unknown>> = [];
  public requested: string[] = [];

  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, name: string) => {
          const action: any = async (input: any) => {
            this.requested.push(name);
            if (name === "getOrganizationMembers") {
              return [
                {
                  id: "00000000-0000-4000-8000-000000000011",
                  organizationId,
                  userId: ownerId,
                  rank: "owner",
                  createdAt: "2026-09-01T10:00:00.000Z",
                  updatedAt: "2026-09-01T10:00:00.000Z",
                  user: { id: ownerId, username: "ada" },
                },
                {
                  id: "00000000-0000-4000-8000-000000000012",
                  organizationId,
                  userId: memberId,
                  rank: "member",
                  createdAt: "2026-09-02T10:00:00.000Z",
                  updatedAt: "2026-09-02T10:00:00.000Z",
                  user: {
                    id: memberId,
                    username: "kim",
                    email: "kim@example.com",
                  },
                  rankName: "Member",
                },
              ];
            }
            if (name === "getOrganizationRanks") {
              return {
                items: [
                  { key: "owner", name: "Owner", permissions: [] },
                  { key: "member", name: "Member", permissions: [] },
                  {
                    key: "release-manager",
                    name: "Release manager",
                    permissions: [],
                  },
                ],
              };
            }
            if (name === "getOrganizationInvitations") {
              return [
                {
                  id: "00000000-0000-4000-8000-000000000021",
                  organizationId,
                  invitedBy: ownerId,
                  email: "pending@example.com",
                  status: "pending",
                  rank: "release-manager",
                  expiresAt: "2026-10-01T10:00:00.000Z",
                  createdAt: "2026-09-03T10:00:00.000Z",
                  updatedAt: "2026-09-03T10:00:00.000Z",
                  version: 1,
                },
              ];
            }
            if (name === "createOrganizationInvitation") {
              this.created.push(input);
            }
            if (name === "assignOrganizationRank") {
              this.assigned.push(input);
            }
            if (name === "removeOrganizationMember") {
              this.removed.push(input.params);
            }
            return { ok: true };
          };
          action.can = () => true;
          return action;
        },
      },
    );
  }
}

describe("OrganizationMembers", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (canManage: boolean) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with({ provide: LinkProvider, use: Links })
      .with(AlephaReact)
      .with(AlephaReactI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentUserAtom, { id: ownerId, roles: ["user"] });
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <OrganizationMembers
            organizationId={organizationId}
            can={(permission) =>
              canManage &&
              (permission === "member:manage" ||
                permission === "invitation:create")
            }
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await view.findByText("kim");
    return { links: alepha.inject(Links), view };
  };

  // The table's row holding this text.
  const rowOf = (view: ReturnType<typeof render>, text: string) =>
    view.getByText(text).closest("tr") as HTMLElement;
  const openMenu = (row: HTMLElement) =>
    fireEvent.click(
      within(row).getByRole("button", { name: "Open row actions" }),
    );

  it("only renders management controls when can allows member management", async () => {
    const managed = await mount(true);
    await managed.view.findByText("pending@example.com");
    // One menu for the member, one for the invitation, none for the owner.
    expect(
      managed.view.getAllByRole("button", { name: "Open row actions" }),
    ).toHaveLength(2);
    expect(managed.view.getByTestId("member-rank")).toBeDefined();
    // axe: the members table with management controls (#Q3338).
    await expectAccessible();
    managed.view.unmount();
    await alepha?.stop();
    alepha = undefined;

    const readOnly = await mount(false);
    expect(
      readOnly.view.queryByRole("button", { name: "Open row actions" }),
    ).toBeNull();
    expect(readOnly.view.queryByTestId("member-rank")).toBeNull();
    expect(
      readOnly.view.queryByRole("button", { name: "Invite member" }),
    ).toBeNull();
    expect(readOnly.links.requested).not.toContain(
      "getOrganizationInvitations",
    );
  });

  it("names each member's rank once per row, in its column, for a manager and for a viewer (#Q3783)", async () => {
    // Case-blind: a viewer reads no ranks, so the badge falls back to the
    // name the member carries, then to the rank's key ("owner").
    const rankLabels = (row: HTMLElement) =>
      within(row).queryAllByText(/^(owner|member)$/i);

    for (const canManage of [true, false]) {
      const { view } = await mount(canManage);
      for (const name of ["ada", "kim"]) {
        expect(rankLabels(rowOf(view, name)), name).toHaveLength(1);
      }
      for (const identity of view.getAllByTestId("member-identity")) {
        expect(rankLabels(identity)).toHaveLength(0);
      }
      view.unmount();
      await alepha?.stop();
      alepha = undefined;
    }
  });

  it("changes a rank from the row, and never the owner's or one's own", async () => {
    const { links, view } = await mount(true);
    // The owner's row, the reader's own here, holds a badge.
    expect(within(rowOf(view, "ada")).queryByTestId("member-rank")).toBeNull();

    fireEvent.keyDown(within(rowOf(view, "kim")).getByTestId("member-rank"), {
      key: "ArrowDown",
    });
    fireEvent.click(
      await view.findByRole("option", { name: "Release manager" }),
    );
    await waitFor(() =>
      expect(links.assigned).toEqual([
        {
          params: { organizationId, userId: memberId },
          body: { key: "release-manager" },
        },
      ]),
    );
  });

  it("finds a member by name or email, and an invitation by its address", async () => {
    const { view } = await mount(true);
    await view.findByText("pending@example.com");
    const search = view.getByPlaceholderText("Search");

    fireEvent.change(search, { target: { value: "KIM@example" } });
    await waitFor(() => expect(view.queryByText("ada")).toBeNull());
    expect(view.getByText("kim")).toBeDefined();
    expect(view.queryByText("pending@example.com")).toBeNull();

    fireEvent.change(search, { target: { value: "pending" } });
    expect(await view.findByText("pending@example.com")).toBeDefined();
    await waitFor(() => expect(view.queryByText("kim")).toBeNull());
  });

  it("shows pending invitations as rows, with their expiry and Revoke, and never offers owner in the invite form", async () => {
    const { links, view } = await mount(true);

    expect(view.getAllByTestId("member-identity")).toHaveLength(2);
    expect(await view.findByText("pending@example.com")).toBeDefined();
    const row = rowOf(view, "pending@example.com");
    expect(within(row).getByText("Invited")).toBeDefined();
    expect(within(row).getByText("Release manager")).toBeDefined();
    expect(row.textContent).toContain("Expires");
    openMenu(row);
    fireEvent.click(await view.findByRole("menuitem", { name: "Revoke" }));
    fireEvent.click(await view.findByRole("button", { name: "Revoke" }));
    await waitFor(() =>
      expect(links.requested).toContain("revokeOrganizationInvitation"),
    );

    const invite = view.getByRole("button", { name: "Invite member" });
    // An icon action stays focusable while disabled: `aria-disabled`.
    await waitFor(() =>
      expect(invite.getAttribute("aria-disabled")).not.toBe("true"),
    );
    fireEvent.click(invite);
    fireEvent.keyDown(await view.findByTestId("invite-rank"), {
      key: "ArrowDown",
    });
    const options = (await view.findAllByRole("option")).map(
      (option) => option.textContent,
    );
    expect(options).toContain("Member");
    expect(options).toContain("Release manager");
    expect(options).not.toContain("Owner");
  });

  it("does not send a blank invitation and sends the selected rank", async () => {
    const { links, view } = await mount(true);

    fireEvent.click(view.getByRole("button", { name: "Invite member" }));
    fireEvent.click(
      await view.findByRole("button", { name: "Send invitation" }),
    );
    expect(links.created).toEqual([]);

    fireEvent.change(view.getByLabelText("Email"), {
      target: { value: " new@example.com " },
    });
    fireEvent.keyDown(view.getByTestId("invite-rank"), { key: "ArrowDown" });
    fireEvent.click(
      await view.findByRole("option", { name: "Release manager" }),
    );
    fireEvent.click(view.getByRole("button", { name: "Send invitation" }));

    await waitFor(() =>
      expect(links.created).toEqual([
        {
          params: { organizationId },
          body: { email: "new@example.com", rank: "release-manager" },
        },
      ]),
    );
  });

  it("removes a member only after confirmation", async () => {
    const { links, view } = await mount(true);

    openMenu(rowOf(view, "kim"));
    // The owner may hand the organization over from the same menu.
    expect(
      await view.findByRole("menuitem", { name: "Transfer ownership" }),
    ).toBeDefined();
    fireEvent.click(await view.findByRole("menuitem", { name: "Remove" }));
    expect(links.removed).toEqual([]);

    fireEvent.click(await view.findByRole("button", { name: "Remove" }));

    await waitFor(() =>
      expect(links.removed).toEqual([{ organizationId, userId: memberId }]),
    );
  });
});
