import { cn, formatBytes, useToast } from "@alepha/ui";
import { FormField, resizeImage } from "@alepha/ui/form";
import type { I18n } from "@lore/core/web";
import type { FileController } from "alepha/api/files";
import { useAction, useClient } from "alepha/react";
import {
  type BaseInputField,
  useFieldValue,
  useFormState,
} from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { ImagePlus, Loader2, Upload, X } from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

export interface BotAvatarUploadProps {
  /**
   * Bound `avatar` field from the bot form (`z.uuid().nullable().optional()`).
   */
  input: BaseInputField;
  /**
   * Field label rendered above the square dropzone.
   */
  label: string;
  /**
   * Disable upload and removal.
   */
  disabled?: boolean;
}

/**
 * Square avatar upload control for `BotDialog` (#Q5503).
 *
 * Stretches to match the stacked Handle + Name column beside it on `sm+`
 * viewports, displays the uploaded avatar full-bleed inside the square, and
 * supports click/drag-and-drop upload or replacement plus removal.
 */
export const BotAvatarUpload = (props: BotAvatarUploadProps) => {
  const form = useFormState(props.input, ["error"]);
  const [value, setValue] = useFieldValue(props.input);
  const client = useClient<FileController>();
  const { tr } = useI18n<I18n, "en">();
  const toast = useToast();
  const inputId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [squareSize, setSquareSize] = useState<number | undefined>(undefined);
  const [localPreview, setLocalPreview] = useState<
    { id: string; url: string } | undefined
  >(undefined);
  const localPreviewRef = useRef(localPreview);

  useEffect(() => {
    localPreviewRef.current = localPreview;
  });

  useEffect(
    () => () => {
      if (localPreviewRef.current?.url.startsWith("blob:")) {
        URL.revokeObjectURL(localPreviewRef.current.url);
      }
    },
    [],
  );

  const fileId = typeof value === "string" && value ? value : undefined;

  useEffect(() => {
    const current = localPreviewRef.current;
    if (current && current.id !== fileId) {
      if (current.url.startsWith("blob:")) {
        URL.revokeObjectURL(current.url);
      }
      setLocalPreview(undefined);
    }
  }, [fileId]);

  useEffect(() => {
    const node = boxRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const mql =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(min-width: 640px)")
        : undefined;
    const sync = () => {
      if (!mql?.matches) {
        setSquareSize(undefined);
        return;
      }
      const height = Math.round(node.getBoundingClientRect().height);
      if (height > 0) {
        setSquareSize((prev) => (prev === height ? prev : height));
      }
    };
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    mql?.addEventListener("change", sync);
    sync();
    return () => {
      observer.disconnect();
      mql?.removeEventListener("change", sync);
    };
  }, []);

  const upload = useAction<[FileList]>(
    {
      handler: async ({ signal }, files) => {
        const picked = files[0];
        if (!picked) return;
        try {
          const resized = await resizeImage(picked, AVATAR_IMAGE_OPTIONS);
          if (resized.size > AVATAR_MAX_SIZE) {
            toast.error(
              tr("chat.bots.form.avatarTooBig", {
                args: [resized.name, formatBytes(AVATAR_MAX_SIZE)],
              }),
            );
            return;
          }
          const resource = await client.uploadFile(
            {
              body: { file: resized },
              query: { bucket: AVATAR_BUCKET },
            },
            { request: { signal } },
          );
          if (signal.aborted) return;
          if (localPreviewRef.current?.url.startsWith("blob:")) {
            URL.revokeObjectURL(localPreviewRef.current.url);
          }
          const objectUrl =
            resized.type.startsWith("image/") &&
            typeof URL.createObjectURL === "function"
              ? URL.createObjectURL(resized)
              : undefined;
          if (objectUrl) {
            setLocalPreview({ id: resource.id, url: objectUrl });
          }
          setValue(resource.id);
        } finally {
          if (fileInputRef.current) fileInputRef.current.value = "";
        }
      },
    },
    [client, setValue, toast, tr],
  );

  const previewUrl =
    fileId && localPreview?.id === fileId
      ? localPreview.url
      : fileId
        ? `/api/files/${fileId}`
        : undefined;

  const openPicker = () => {
    if (props.disabled || upload.loading) return;
    fileInputRef.current?.click();
  };

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files?.length) {
      void upload.run(event.target.files);
    }
  };

  const handleDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragOver(false);
    if (props.disabled || upload.loading) return;
    if (event.dataTransfer.files?.length) {
      void upload.run(event.dataTransfer.files);
    }
  };

  const remove = () => {
    if (props.disabled || upload.loading) return;
    if (localPreviewRef.current?.url.startsWith("blob:")) {
      URL.revokeObjectURL(localPreviewRef.current.url);
    }
    setLocalPreview(undefined);
    setValue(undefined);
  };

  return (
    <FormField
      id={inputId}
      label={props.label}
      error={form.error?.message}
      onBlur={() => props.input.form?.blur(props.input.path)}
      className="h-full"
    >
      <div
        ref={boxRef}
        data-testid="chat-agent-avatar-box"
        style={squareSize ? { width: squareSize } : undefined}
        className="relative aspect-square size-28 shrink-0 sm:aspect-auto sm:size-auto sm:min-h-28 sm:w-28 sm:flex-1"
        onDragOver={(event) => {
          event.preventDefault();
          if (!props.disabled && !upload.loading) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
      >
        <input
          ref={fileInputRef}
          id={inputId}
          name={props.input.props.name}
          type="file"
          accept="image/*"
          disabled={props.disabled || upload.loading}
          onChange={handleInputChange}
          data-testid="chat-agent-avatar-input"
          className="hidden"
        />
        <button
          type="button"
          disabled={props.disabled || upload.loading}
          aria-busy={upload.loading || undefined}
          aria-label={
            previewUrl
              ? tr("chat.bots.form.avatarReplace")
              : tr("chat.bots.form.avatarUpload")
          }
          data-testid="chat-agent-avatar-trigger"
          onClick={openPicker}
          className={cn(
            "group dark:bg-input/30 relative flex size-full cursor-pointer items-center justify-center overflow-hidden rounded-lg border bg-transparent transition-colors",
            "focus-visible:border-ring focus-visible:ring-ring/50 outline-none focus-visible:ring-3",
            "disabled:pointer-events-none disabled:opacity-50",
            previewUrl
              ? "border-border border-solid"
              : "border-input hover:bg-hover-weak border-dashed",
            dragOver && "border-primary bg-hover-weak border-solid",
          )}
        >
          {previewUrl ? (
            <>
              <img
                src={previewUrl}
                alt={props.label}
                data-testid="chat-agent-avatar-preview"
                className="size-full object-cover"
              />
              <span
                aria-hidden
                className={cn(
                  "bg-background/70 text-foreground absolute inset-0 flex items-center justify-center transition-opacity",
                  upload.loading
                    ? "opacity-100"
                    : "opacity-0 group-hover:opacity-100",
                )}
              >
                {upload.loading ? (
                  <Loader2 className="size-5 animate-spin" />
                ) : (
                  <Upload className="size-5" />
                )}
              </span>
            </>
          ) : (
            <span className="text-muted-foreground flex items-center justify-center">
              {upload.loading ? (
                <Loader2 className="size-6 animate-spin" />
              ) : (
                <ImagePlus className="size-6" />
              )}
            </span>
          )}
        </button>
        {previewUrl && !props.disabled && !upload.loading && (
          <button
            type="button"
            data-slot="control-clear"
            data-testid="chat-agent-avatar-remove"
            aria-label={tr("chat.bots.form.avatarRemove")}
            onClick={(event) => {
              event.stopPropagation();
              remove();
            }}
            className="bg-background/90 text-muted-foreground hover:text-foreground border-border hover:bg-hover-weak absolute top-1.5 right-1.5 flex size-6 cursor-pointer items-center justify-center rounded-md border shadow-xs transition-colors"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
    </FormField>
  );
};

const AVATAR_BUCKET = "chat-agent-avatars";
const AVATAR_MAX_SIZE = 2 * 1024 * 1024;
const AVATAR_IMAGE_OPTIONS = { maxWidth: 256 };

export default BotAvatarUpload;
