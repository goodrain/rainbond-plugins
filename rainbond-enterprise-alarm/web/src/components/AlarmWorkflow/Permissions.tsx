import React, { createContext, useContext, useEffect, useState } from 'react';
import { CommonStateContext } from '@/App';
import { getMenuPerm, getPerm } from '@/services/common';

const PermissionsContext = createContext<{ can: (operation: string) => boolean; error: boolean; retry: () => void }>({ can: () => false, error: false, retry: () => {} });

export function AlarmPermissionsProvider({ children }: { children: React.ReactNode }) {
  const { profile } = useContext(CommonStateContext);
  const admin = profile.roles?.includes('Admin') || profile.admin === true;
  const [permissions, setPermissions] = useState<string[]>([]);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setPermissions([]);
    setError(false);
    if (!admin) {
      getMenuPerm()
        .then((res) => {
          if (active) setPermissions(res.dat || []);
        })
        .catch(() => {
          if (active) setError(true);
        });
    }
    return () => {
      active = false;
    };
  }, [admin, profile.id, revision]);
  return (
    <PermissionsContext.Provider value={{ can: (operation) => admin || permissions.includes(operation), error, retry: () => setRevision((value) => value + 1) }}>
      {children}
    </PermissionsContext.Provider>
  );
}

export const useAlarmPermissions = () => useContext(PermissionsContext);

export function useWritableGroups(ids: number[]) {
  const { profile } = useContext(CommonStateContext);
  const admin = profile.roles?.includes('Admin') || profile.admin === true;
  const key = [...new Set(ids.filter((id) => Number.isFinite(id) && id > 0))].sort((a, b) => a - b).join(',');
  const [writable, setWritable] = useState<number[]>([]);
  useEffect(() => {
    let active = true;
    setWritable([]);
    if (!admin && key) {
      Promise.all(
        key.split(',').map(async (id) => {
          try {
            return (await getPerm(id, 'rw')).dat === true ? Number(id) : undefined;
          } catch {
            return undefined;
          }
        }),
      ).then((results) => {
        if (active) setWritable(results.filter((id): id is number => id !== undefined));
      });
    }
    return () => {
      active = false;
    };
  }, [admin, key, profile.id]);
  return (id: number) => admin || writable.includes(id);
}
