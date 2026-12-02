import type pg from 'pg';

type Db = pg.Pool | pg.PoolClient;

export interface RoutingKey {
  state: string | null;
  source: string;
}

/**
 * Picks the next owner for a new Lead: state rule, else source rule, else the default rule.
 * One statement locks the rule row and bumps its counter, so concurrent workers alternate
 * owners without skipping or duplicating. In UPDATE ... RETURNING the column is the new
 * value, hence `rr_counter - 1`. Returns null when no rule matches.
 */
export async function pickOwner(db: Db, key: RoutingKey): Promise<string | null> {
  const r = await db.query<{ owner_id: string }>(
    `with pick as (
       select id from routing_rules
       where (state = $1 and source is null)
          or (source = $2 and state is null)
          or (state is null and source is null)
       order by (state is not null) desc, (source is not null) desc
       limit 1
       for update
     )
     update routing_rules r
        set rr_counter = r.rr_counter + 1
       from pick
      where r.id = pick.id
     returning r.owner_ids[((r.rr_counter - 1) % cardinality(r.owner_ids))::int + 1] as owner_id`,
    [key.state, key.source],
  );
  return r.rows[0]?.owner_id ?? null;
}

/** Idempotent: one default rule (state and source null); replaces the owners and resets the counter. */
export async function setDefaultRule(db: Db, ownerIds: string[]): Promise<void> {
  if (ownerIds.length === 0) throw new Error('setDefaultRule needs at least one owner id');
  await db.query(
    `insert into routing_rules (state, source, owner_ids) values (null, null, $1)
     on conflict (state, source) do update set owner_ids = excluded.owner_ids, rr_counter = 0`,
    [ownerIds],
  );
}
