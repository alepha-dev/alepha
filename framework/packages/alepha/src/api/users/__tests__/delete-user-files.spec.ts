import { Alepha } from "alepha";
import {
  $storage,
  AlephaApiFiles,
  FileController,
  FileService,
} from "alepha/api/files";
import { FileNotFoundError, FileStorageProvider } from "alepha/bucket";
import { AlephaOrmTestPostgres, DbEntityNotFoundError } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { NotFoundError } from "alepha/server";
import { FileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import {
  $realm,
  AdminUserController,
  MyAccountController,
  RealmProvider,
  UserService,
  UserStorage,
} from "../index.ts";

/**
 * What a deleted account leaves in `alepha/api/files`: not its picture, and
 * not its name on the files it added elsewhere.
 */
const operator: UserAccountToken = {
  id: "00000000-0000-0000-0000-000000000001",
  name: "Test Admin",
  roles: ["admin"],
};

class ProjectStorage {
  documents = $storage({ name: "documents" });
}

const setup = async () => {
  const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
  alepha.with(AlephaOrmTestPostgres);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaApiFiles);
  alepha.with(ProjectStorage);
  alepha.with(() => ({ realm: $realm({ features: { avatars: true } }) }));
  await alepha.start();

  const users = alepha.inject(RealmProvider).userRepository();
  const avatars = alepha.inject(UserStorage).avatars;
  const documents = alepha.inject(ProjectStorage).documents;
  const png = () =>
    alepha.inject(FileSystemProvider).createFile({
      text: "not really a png",
      name: "file.png",
      type: "image/png",
    });

  const account = async (username: string) => {
    const user = await users.create({
      username,
      email: `${username}@example.com`,
    });
    const uploader = { id: user.id, name: "Ada Lovelace" };
    const picture = await avatars.upload(png(), { user: uploader });
    await users.updateById(user.id, { picture: picture.id });
    const document = await documents.upload(png(), { user: uploader });
    return { user, picture, document };
  };

  return { alepha, users, documents, account, avatars, png };
};

type Ctx = Awaited<ReturnType<typeof setup>>;

/**
 * Whether the picture's bytes are still in the storage, whatever the row says.
 */
const isStored = async (ctx: Ctx, blobId: string) => {
  try {
    await ctx.alepha
      .inject(FileStorageProvider)
      .download(ctx.avatars.name, blobId);
    return true;
  } catch (error) {
    if (error instanceof FileNotFoundError) {
      return false;
    }
    throw error;
  }
};

describe("alepha/api/users - the files of a deleted account", () => {
  it("should delete the picture and forget the name when an account deletes itself", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { user, picture, document } = await ctx.account("files-self");
    expect(document.creatorName).toBe("Ada Lovelace");
    expect(await isStored(ctx, picture.blobId)).toBe(true);

    await ctx.alepha
      .inject(MyAccountController)
      .deleteMyAccount({ body: { confirm: user.email! } }, {
        user: { id: user.id, realm: "users", sessionId: "s-1" },
      } as never);

    await expect(
      ctx.alepha
        .inject(FileController)
        .streamPublicFile({ params: { id: picture.id } }),
    ).rejects.toThrow("not found");
    await expect(
      ctx.alepha.inject(FileService).getFileById(picture.id, {
        bucket: ctx.avatars.name,
      }),
    ).rejects.toThrow(NotFoundError);
    expect(await isStored(ctx, picture.blobId)).toBe(false);

    const kept = await ctx.alepha.inject(FileService).getFileById(document.id);
    expect(kept.creatorName).toBeUndefined();
    expect(await ctx.documents.exists(document.id)).toBe(true);
  });

  it("should do the same when an admin deletes the account, and touch nobody else's files", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { user, picture, document } = await ctx.account("files-admin");
    const other = await ctx.account("files-other");

    await ctx.alepha
      .inject(AdminUserController)
      .deleteUser({ params: { id: user.id } }, { user: operator });

    const files = ctx.alepha.inject(FileService);
    expect(await ctx.avatars.exists(picture.id)).toBe(false);
    expect(await isStored(ctx, picture.blobId)).toBe(false);
    expect((await files.getFileById(document.id)).creatorName).toBeUndefined();

    expect(await ctx.avatars.exists(other.picture.id)).toBe(true);
    expect((await files.getFileById(other.document.id)).creatorName).toBe(
      "Ada Lovelace",
    );
  });

  it("should keep a picture another account still shows", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { user, picture } = await ctx.account("files-shared");
    const other = await ctx.users.create({
      username: "files-sharing",
      email: "files-sharing@example.com",
      picture: picture.id,
    });

    await ctx.alepha.inject(UserService).deleteUser(user.id);

    expect(await ctx.avatars.exists(picture.id)).toBe(true);
    expect((await ctx.users.getById(other.id)).picture).toBe(picture.id);
  });

  it("should delete a picture copied from an OAuth provider, and no default file somebody else added", async ({
    expect,
  }) => {
    const ctx = await setup();
    const files = ctx.alepha.inject(FileService);
    const ada = await ctx.users.create({
      username: "files-oauth",
      email: "files-oauth@example.com",
    });
    const eve = await ctx.users.create({
      username: "files-pointing",
      email: "files-pointing@example.com",
    });
    const copied = await files.uploadFile(ctx.png(), { user: { id: ada.id } });
    const foreign = await files.uploadFile(ctx.png(), {
      user: { id: operator.id },
    });
    await ctx.users.updateById(ada.id, { picture: copied.id });
    await ctx.users.updateById(eve.id, { picture: foreign.id });

    await ctx.alepha.inject(UserService).deleteUser(ada.id);
    await ctx.alepha.inject(UserService).deleteUser(eve.id);

    await expect(files.getFileById(copied.id)).rejects.toThrow(
      DbEntityNotFoundError,
    );
    expect((await files.getFileById(foreign.id)).id).toBe(foreign.id);
  });

  it("should delete an account whose picture is a provider's URL", async ({
    expect,
  }) => {
    const ctx = await setup();
    const user = await ctx.users.create({
      username: "files-url",
      email: "files-url@example.com",
      picture: "https://example.com/ada.png",
    });

    await ctx.alepha.inject(UserService).deleteUser(user.id);

    expect(
      await ctx.users.findOne({ where: { id: { eq: user.id } } }),
    ).toBeUndefined();
  });
});
