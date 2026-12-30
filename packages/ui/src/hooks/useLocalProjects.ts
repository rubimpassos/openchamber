import React from 'react';
import { useProjectsInSidebarOrder } from '@/components/session/sidebar/list/useProjectsInSidebarOrder';
import { locationOf } from '@/lib/locations/location';
import { useProjectsStore } from '@/stores/useProjectsStore';

export const useLocalProjects = () => {
  const projects = useProjectsInSidebarOrder(useProjectsStore((state) => state.projects));
  return React.useMemo(() => projects.filter(({ path }) => locationOf(path).kind === 'local'), [projects]);
};
