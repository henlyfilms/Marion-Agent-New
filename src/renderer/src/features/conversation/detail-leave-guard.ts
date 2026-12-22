export type DetailLeaveGuard = (leave: () => void) => void;
export type RegisterLeaveGuard = (guard: DetailLeaveGuard) => () => void;

export function createLeaveGuards(): { register: RegisterLeaveGuard; leave: DetailLeaveGuard } {
  const guards = new Set<DetailLeaveGuard>();
  return {
    register: (guard) => {
      guards.add(guard);
      return () => {
        guards.delete(guard);
      };
    },
    leave: (done) => [...guards].reduceRight<() => void>((next, guard) => () => guard(next), done)(),
  };
}
