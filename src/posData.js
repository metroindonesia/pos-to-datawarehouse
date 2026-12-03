// posData.js

export async function getPosDataByid(id, mysqlConn) {
  const data = {};

  try {
    console.log(`[posData ${id}] 1. Query header...`);
    const [header] = await mysqlConn.query(
      `SELECT A.id AS bon_id, A.store_no, A.sales_date AS bon_date, A.time_stamp AS bon_time, 
       A.transaction_no, A.pos_code, A.total_gross, A.total_netsales, A.total_payment, 
       A.cashier_id, A.loyalty_member, A.loyalty_id, A.loyalty_name, A.transaction_type, 
       A.transaction_status, A.transaction_flag, A.cancel_transaction_no, A.deposit_transaction_no, 
       A.flag, COALESCE(B.site_code, (SELECT site_code FROM master_pos_site WHERE store_no = A.store_no LIMIT 1)
       ) AS site_code, COALESCE((SELECT site_name FROM master_pos_site WHERE site_code = B.site_code LIMIT 1),
       (SELECT site_name FROM master_pos_site WHERE store_no = A.store_no LIMIT 1)) AS site_name, B.channel AS channel_id, 
       (SELECT channel FROM pos_channel WHERE id = B.channel LIMIT 1) AS channel_name, 
       (SELECT id_edc FROM sales_edc WHERE sales_summary_id = A.id LIMIT 1) AS edc_id, A.time_stamp AS timestamp
       FROM sales_summary A 
       LEFT JOIN sales_site B ON A.id = B.sales_summary_id
      WHERE A.transaction_type NOT IN ('DEPOSIT')
        AND A.transaction_status = 'FINISH'
        AND A.pos_code NOT IN ('asd','qwe','zxc','T01','T02','fhy')
        AND A.id = ?`,
      [id],
    );
    console.log(`[posData ${id}] 1. Header selesai (${header.length} rows)`);

    console.log(`[posData ${id}] 2. Query raw items...`);
    const [rawItems] = await mysqlConn.query(
      `SELECT A.id as line_id, A.sales_summary_id as bon_id, A.dept_no, A.class_no, A.sku, 
              A.sku_promo, A.sku_promo_adhoc, A.qty, A.original_price, A.sales_price, 
              A.gross, A.netsales, A.staff_id, A.staff_name, A.barcode1, A.barcode2, A.flag,
              A.time_stamp as timestamp
       FROM sales_item A
       WHERE A.sales_summary_id = ?`,
      [id],
    );

    console.log(`[posData ${id}] 2. Raw items selesai (${rawItems.length} rows)`);

    console.log(`[posData ${id}] 3. Query discounts...`);

    let discounts = [];
    if (rawItems.length > 0) {
      const [discRows] = await mysqlConn.query(
        `SELECT id, sales_item_id, discount_type, discount_value, staff_id, discount_code
         FROM sales_item_discount
         WHERE sales_summary_id = ?
         ORDER BY id ASC`,
        [id],
      );
      discounts = discRows;
    }

    console.log(`[posData ${id}] 3. Discounts selesai (${discounts.length} rows)`);

    const items = rawItems.map((item) => {
      const gross0 = Number(item.gross) || 0;
      const netsales0 = Number(item.netsales) || 0;
      const itemDiscounts = discounts.filter((d) => d.sales_item_id === item.line_id);

      // Hitung Staff Discount
      let staffDisc = 0;
      let karId = null;
      for (const d of itemDiscounts) {
        if (d.discount_type === "STAFF DISCOUNT") {
          staffDisc += Number(d.discount_value) || 0;
          karId = d.staff_id;
        }
      }

      // Ambil diskon terakhir (MAX id)
      const lastDisc = itemDiscounts.length > 0 ? itemDiscounts[itemDiscounts.length - 1] : null;
      const discountType = lastDisc ? lastDisc.discount_type : null;
      const discountCode = lastDisc ? lastDisc.discount_code : null;

      // Logika gross
      const discPctCalc = gross0 > 0 ? Math.round(((gross0 - netsales0) / gross0) * 100) : 0;
      const finalGross = discPctCalc < 21 ? gross0 : netsales0;

      // Logika discount_value
      let discountValue = 0;
      if (String(item.sku || "").length === 8) {
        discountValue = gross0 - netsales0;
      } else if (discountType === "STAFF DISCOUNT") {
        discountValue = 0;
      } else if (discPctCalc < 21) {
        discountValue = gross0 - netsales0;
      } else {
        discountValue = 0;
      }

      const discountPercentage = gross0 > 0 ? ((gross0 - netsales0) / gross0) * 100 : 0;

      return {
        line_id: item.line_id,
        bon_id: item.bon_id,
        dept_no: item.dept_no,
        class_no: item.class_no,
        sku: item.sku,
        sku_promo: item.sku_promo,
        sku_promo_adhoc: item.sku_promo_adhoc,
        qty: item.qty,
        original_price: item.original_price,
        sales_price: item.sales_price,
        gross: finalGross,
        netsales: netsales0,
        staff_id: item.staff_id,
        staff_name: item.staff_name,
        barcode1: item.barcode1,
        barcode2: item.barcode2,
        flag: item.flag,
        staff_disc: staffDisc,
        kar_id: karId,
        discount_type: discountType,
        discount_value: discountValue,
        discount_percentage: discountPercentage,
        discount_code: discountCode,
        timestamp: item.timestamp,
      };
    });

    console.log(`[posData ${id}] 4. Query payments...`);

    const [payments] = await mysqlConn.query(
      `SELECT A.id as line_id, A.sales_summary_id as bon_id, A.method, A.code, A.card_no, A.amount, A.approval_code,
              A.flag, A.time_stamp as timestamp
       FROM sales_payment A
       WHERE A.sales_summary_id = ?`,
      [id],
    );
    console.log(`[posData ${id}] 4. Payments selesai (${payments.length} rows)`);

    data.header = header;
    data.items = items;
    data.payments = payments;

    return data;
  } catch (err) {
    throw err;
  }
}
