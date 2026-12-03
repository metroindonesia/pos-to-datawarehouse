import fs from "fs";
import path from "path";
import { uniqid } from "./uniqid.js";
import { getPosDataByid } from "./posData.js";
import { writePosData } from "./whData.js";
import { summaryPayments } from "./whSumPayment.js";
import { summaryItems } from "./whSumItems.js";

let isSyncing = false;

function writeLog(message, isError = false) {
  const logDir = path.join(process.cwd(), "logs");
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }
  const logFile = path.join(logDir, "sync.log");
  const timestamp = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Jakarta" });
  const formattedMessage = `[${timestamp}] [${isError ? "ERROR" : "INFO"}] ${message}\n`;
  const cleanMessage = formattedMessage.replace(/\x1b\[\d+m/g, "");
  fs.appendFileSync(logFile, cleanMessage, "utf8");
}

export async function dataSynchronize(mysqlPool, pgDb) {
  if (isSyncing) {
    console.log(`[${new Date().toISOString()}] Synchronization already in progress. Skipping...`);
    return;
  }

  isSyncing = true;
  console.log(`[${new Date().toISOString()}] Starting data synchronization...`);

  let totalSyncedRows = 0;
  try {
    await mysqlPool.query(
      `UPDATE sales_transfer_queue   
       SET process_status = 0,
           sync_batch = NULL,
           process_iscompleted = 0,
           process_start = NULL,
           process_completed = NULL,
           process_expired = NULL 
       WHERE process_iscompleted = 0 
         AND process_expired < NOW()
         AND sales_summary_id IN (
           SELECT id FROM sales_summary WHERE sales_date between '2026-10-01' and '2026-10-31'
         )`,
    );

    const batch = uniqid();
    console.log(`Generated sync batch: ${batch}`);

    const intervalMinutes = parseInt(process.env.PROCESS_EXPIRED_INTERVAL_MINUTES || "10", 10);
    const [result] = await mysqlPool.query(
      `UPDATE sales_transfer_queue 
       SET sync_batch = ?, 
           process_expired = DATE_ADD(NOW(), INTERVAL ? MINUTE) 
       WHERE sync_batch IS NULL 
         AND sales_summary_id IN (
           SELECT id FROM sales_summary WHERE sales_date between '2026-10-01' and '2026-10-31'
         )`,
      [batch, intervalMinutes],
    );
    console.log(`Updated ${result.affectedRows} rows in sales_transfer_queue with batch: ${batch}`);

    let hasMoreRows = true;
    while (hasMoreRows) {
      const [rows] = await mysqlPool.query(
        `SELECT id, sales_summary_id, data_method 
         FROM sales_transfer_queue 
         WHERE sync_batch = ? AND process_status = 0 
         ORDER BY time_stamp ASC 
         LIMIT 5`,
        [batch],
      );

      if (!rows || rows.length === 0) {
        hasMoreRows = false;
        break;
      }

      console.log(`\n--- Memproses batch antrean (${rows.length} transaksi) ---`);

      for (const row of rows) {
        const { id, sales_summary_id, data_method } = row;

        await mysqlPool.query(`UPDATE sales_transfer_queue SET process_status = 1, process_start = NOW() WHERE id = ?`, [id]);

        try {
          console.log(`\n>>> [START ID ${sales_summary_id}] <<<`);

          console.time(`1. getPosDataByid [${sales_summary_id}]`);
          const posData = await getPosDataByid(sales_summary_id, mysqlPool);
          console.timeEnd(`1. getPosDataByid [${sales_summary_id}]`);

          await pgDb.tx(async (tx) => {
            console.time(`2. writePosData [${sales_summary_id}]`);
            await writePosData(posData, data_method, tx);
            console.timeEnd(`2. writePosData [${sales_summary_id}]`);

            console.time(`3. summaryItems [${sales_summary_id}]`);
            await summaryItems(tx, sales_summary_id, data_method);
            console.timeEnd(`3. summaryItems [${sales_summary_id}]`);

            console.time(`4. summaryPayments [${sales_summary_id}]`);
            await summaryPayments(tx, sales_summary_id, data_method);
            console.timeEnd(`4. summaryPayments [${sales_summary_id}]`);
          });

          await mysqlPool.query(
            `UPDATE sales_transfer_queue 
             SET process_iscompleted = 1, 
                 process_status = 2, 
                 process_completed = NOW() 
             WHERE id = ?`,
            [id],
          );

          totalSyncedRows++;
          console.log(`[SUCCESS] sales_summary_id ${sales_summary_id} (Queue ID: ${id}) selesai disinkronisasi.`);
        } catch (itemErr) {
          console.error(`[FAILED] Gagal pada sales_summary_id ${sales_summary_id}:`, itemErr.message);

          await mysqlPool.query(`UPDATE sales_transfer_queue SET process_status = 0, process_start = NULL WHERE id = ?`, [id]);

          throw itemErr;
        }
      }
    }

    const successMsg = totalSyncedRows === 0 ? "Tidak ada data pending yang harus disync" : `Synchronization completed successfully. Total rows synchronized: ${totalSyncedRows}`;
    console.log(`[${new Date().toISOString()}] ${successMsg}`);
    writeLog(successMsg);
  } catch (error) {
    const errorMsg = `Error during synchronization: ${error.message}`;
    console.error(`[${new Date().toISOString()}] \x1b[31mError\x1b[0m during synchronization:`, error.message);
    writeLog(errorMsg, true);
  } finally {
    isSyncing = false;
  }
}
