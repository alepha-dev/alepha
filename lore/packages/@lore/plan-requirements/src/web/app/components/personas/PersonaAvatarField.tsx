import { Button } from "@alepha/ui";
import { type I18n } from "@lore/core/web";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { ImageUp, Trash2 } from "lucide-react";
import { useRef, useState } from "react";

import type { PersonaController } from "../../../../api/controllers/PersonaController.ts";
import type { PersonaResource } from "../../../../api/schemas/personaResourceSchema.ts";
import PersonaAvatar from "./PersonaAvatar.tsx";

export interface PersonaAvatarFieldProps {
  persona: PersonaResource;
}

/**
 * The persona's picture, on the edit form (#Q4598): uploaded on its own, at
 * once, since a file is not a field the form submits. A public demo copy's
 * login cards load it from Lore (#Q4605); without one they show initials.
 */
const PersonaAvatarField = (props: PersonaAvatarFieldProps) => {
  const { tr } = useI18n<I18n, "en">();
  const personaApi = useClient<PersonaController>();
  const input = useRef<HTMLInputElement>(null);
  const [fileId, setFileId] = useState(props.persona.avatarFileId);

  const upload = useAction<[file: File], void>(
    {
      handler: async (_ctx, file) => {
        const saved = await personaApi.uploadPersonaAvatar({
          params: { id: props.persona.id },
          body: { file },
        });
        setFileId(saved.avatarFileId);
      },
    },
    [personaApi, props.persona.id],
  );
  const remove = useAction<[], void>(
    {
      handler: async () => {
        await personaApi.deletePersonaAvatar({
          params: { id: props.persona.id },
        });
        setFileId(undefined);
      },
    },
    [personaApi, props.persona.id],
  );

  return (
    <div className="flex items-center gap-3" data-testid="persona-avatar-field">
      <PersonaAvatar
        name={props.persona.name}
        fileId={fileId}
        className="size-12"
      />
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        aria-label={tr("requirements.persona.avatar.upload")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void upload.run(file);
        }}
      />
      <Button
        type="button"
        size="sm"
        variant="outlined"
        loading={upload.loading}
        disabled={remove.loading}
        onClick={() => input.current?.click()}
      >
        <ImageUp className="size-4" />
        {tr("requirements.persona.avatar.upload")}
      </Button>
      {fileId ? (
        <Button
          type="button"
          size="sm"
          variant="minimal"
          loading={remove.loading}
          disabled={upload.loading}
          onClick={() => void remove.run()}
        >
          <Trash2 className="size-4" />
          {tr("requirements.persona.avatar.remove")}
        </Button>
      ) : null}
    </div>
  );
};

export default PersonaAvatarField;
