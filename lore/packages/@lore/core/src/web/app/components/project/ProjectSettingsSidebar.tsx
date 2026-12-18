import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { ArrowLeft } from "lucide-react";
import type { ComponentType } from "react";

export interface ProjectSettingsSidebarSection {
  key: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  href: string;
  active: boolean;
}

export interface ProjectSettingsSidebarProps {
  /**
   * Destination of the "Back to project" row: the last Project page of this
   * session, or the project dashboard.
   */
  backHref: string;
  /**
   * Visible settings sections in declared `order`, each linking to its first
   * visible tab.
   */
  sections: ProjectSettingsSidebarSection[];
}

/**
 * The Settings mode sidebar body (#Q5603): a "Back to project" row (plain
 * 16 px arrow, no tile, muted label), the group separator the tiles nav draws,
 * then one neutral-tile row per visible section with the open one active.
 */
const ProjectSettingsSidebar = (props: ProjectSettingsSidebarProps) => {
  const { tr } = useI18n();
  const backLabel = tr("project.settings.back");

  return (
    <>
      <SidebarGroup>
        <SidebarGroupContent>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip={backLabel}
                className="text-muted-foreground hover:text-sidebar-foreground h-9 gap-2.5 rounded-lg px-1.5 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0! group-data-[collapsible=icon]:p-0!"
                render={
                  <Link
                    href={props.backHref}
                    prefetch="hover"
                    data-testid="settings-back-to-project"
                  />
                }
              >
                <span className="flex size-6 shrink-0 items-center justify-center">
                  <ArrowLeft className="size-4 rtl:rotate-180" />
                </span>
                <span className="group-data-[collapsible=icon]:hidden">
                  {backLabel}
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>
      <SidebarGroup>
        <SidebarGroupContent>
          <SidebarMenu>
            {props.sections.map((section) => {
              const Icon = section.icon;
              return (
                <SidebarMenuItem key={section.key}>
                  <SidebarMenuButton
                    isActive={section.active}
                    tooltip={section.label}
                    className="text-sidebar-foreground/80 hover:text-sidebar-foreground h-9 gap-2.5 rounded-lg px-1.5"
                    render={
                      <Link
                        href={section.href}
                        prefetch="hover"
                        aria-current={section.active ? "page" : undefined}
                      />
                    }
                  >
                    <span
                      data-slot="sidebar-nav-tile"
                      data-tone="neutral"
                      data-active={section.active ? "" : undefined}
                      className="flex size-6 shrink-0 items-center justify-center rounded-md transition-colors"
                    >
                      <Icon className="size-3.5" />
                    </span>
                    <span>{section.label}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>
    </>
  );
};

export default ProjectSettingsSidebar;
