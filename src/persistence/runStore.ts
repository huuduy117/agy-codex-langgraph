import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import type { RunSnapshot } from "../server.js";

export class RunStore {
  readonly saver: SqliteSaver;

  constructor(filename = path.join(homedir(), ".agy-codex", "studio.sqlite")) {
    if (filename !== ":memory:")
      mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    this.saver = SqliteSaver.fromConnString(filename);
    const db = this.saver.db;
    try {
      // One local coordinator owns this database, including its LangGraph writes.
      db.pragma("locking_mode = EXCLUSIVE");
      db.pragma("journal_mode = WAL");
      db.pragma("synchronous = FULL");
      db.exec(
        "CREATE TABLE IF NOT EXISTS studio_runs (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL)",
      );
      db.exec(`
       CREATE TABLE IF NOT EXISTS model_results (thread TEXT, request TEXT, attempt TEXT, result TEXT NOT NULL, PRIMARY KEY(thread, request));
       CREATE INDEX IF NOT EXISTS studio_created ON studio_runs(json_extract(snapshot,'$.createdAt'));
       CREATE INDEX IF NOT EXISTS studio_queue_created ON studio_runs(json_extract(snapshot,'$.queueId'),json_extract(snapshot,'$.createdAt'));
       CREATE INDEX IF NOT EXISTS studio_status ON studio_runs(json_extract(snapshot,'$.runStatus'));
      `);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  save(run: RunSnapshot) {
    this.saver.db
      .prepare(
        `INSERT INTO studio_runs(id, snapshot) VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET snapshot = excluded.snapshot`,
      )
      .run(run.threadId, JSON.stringify(run));
  }

  saveAll(runs: RunSnapshot[]) {
    this.saver.db.transaction(() => {
      for (const run of runs) this.save(run);
    })();
  }

  get(id:string):RunSnapshot|undefined {
    const json=this.saver.db.prepare("SELECT snapshot FROM studio_runs WHERE id=?").pluck().get(id);
    return json?JSON.parse(String(json)):undefined;
  }
  page(limit:number,offset:number,queue?:string,before?:string):RunSnapshot[]{
    const sql=`SELECT snapshot FROM studio_runs WHERE json_extract(snapshot,'$.createdAt') < ?
      ${queue?"AND json_extract(snapshot,'$.queueId')=?":""}
      ORDER BY json_extract(snapshot,'$.createdAt') DESC,rowid DESC LIMIT ? OFFSET ?`;
    return this.saver.db.prepare(sql).pluck().all(before??"9999",...(queue?[queue]:[]),limit,offset).map(j=>JSON.parse(String(j)));
  }
  results(thread:string){
    const db=this.saver.db;
    return {
      get(request:string){
        const value=db.prepare("SELECT result FROM model_results WHERE thread=? AND request=?").pluck().get(thread,request);
        return value===undefined?undefined:JSON.parse(String(value));
      },
      put(request:string,attempt:string,result:unknown,save:()=>void){
        db.transaction(()=>{
          db.prepare("INSERT INTO model_results VALUES (?,?,?,?)").run(thread,request,attempt,JSON.stringify(result));
          save();
        })();
      }
    };
  }
  removeHistory(id:string){
    const db=this.saver.db;
    db.transaction(()=>{
      for(const table of ["writes","checkpoints"])if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)){
        db.prepare("DELETE FROM "+table+" WHERE thread_id=?").run(id);
      }
      db.prepare("DELETE FROM model_results WHERE thread=?").run(id);
      db.prepare("DELETE FROM studio_runs WHERE id=?").run(id);
    })();
  }
  load(activeOnly=false): RunSnapshot[] {
    const records = this.saver.db
      .prepare("SELECT snapshot FROM studio_runs "+(activeOnly?
        "WHERE json_extract(snapshot,'$.runStatus') NOT IN ('done','failed','stopped') OR json_extract(snapshot,'$.queuePaused')=1 OR json_extract(snapshot,'$.draftEpic')=1 OR json_extract(snapshot,'$.epic.id') IS NOT NULL ":"")+"ORDER BY rowid")
      .pluck()
      .all();
    return records.map((json) => JSON.parse(String(json)));
  }
}
