import pgPromise from "pg-promise";

const pgp = pgPromise();

export async function summaryItems(tx, id, data_method) {
  try {
    const taxPct = 1.11;

    // ✅ Diubah: Menggunakan $1 alih-alih ?
    const items = await tx.query(
      `SELECT B.line_id , B.bon_id, A.bon_date, A.bon_time, A.store_no , C.branch_name as store_name,
              A.transaction_no, A.pos_code , A.site_code, A.channel,  A.cashier_id, A.loyalty_member, 
              A.loyalty_id, A.loyalty_name, A.transaction_type, A.transaction_status, A.transaction_flag, 
              B.dept_no, B.class_no as brand_no, D.brand_name as brand_name, B.sku, B.sku_promo, 
              B.sku_promo_adhoc, B.qty, B.original_price, B.sales_price, B.sales_gross, B.sales_nett,
              B.staff_id, B.staff_name, B.discount_type, B.discount_value, B.discount_percentage, D.shrinkage,
              B.flag, E.remark_item
       FROM bonitem B
       LEFT JOIN bon A ON B.bon_id = A.bon_id
       LEFT JOIN branch C ON A.store_no = C.branch_no
       LEFT JOIN brand D ON B.class_no = D.brand_id
       LEFT JOIN flag_master E on B.flag = E.flag_id 
       WHERE B.bon_id = $1
         AND A.transaction_type NOT IN('DEPOSIT')
         AND A.transaction_status = 'FINISH'
         AND B.flag NOT IN('1','2')
         AND A.pos_code NOT IN('asd','qwe','zxc','T01','T02','fhy')`,
      [id],
    );

    if (!items || items.length === 0) {
      throw new Error(`[DATA INCONSISTENT] Data bonitem kosong untuk bon_id: ${id}`);
    }

    const storeNos = new Set();
    const brandNos = new Set();
    const skuPromos = new Set();
    const bonDates = new Set();

    items.forEach((item) => {
      if (item.shrinkage !== "DP") {
        const skuPromo = item.sku_promo_adhoc && item.sku_promo_adhoc !== "000000" ? item.sku_promo_adhoc : item.sku_promo;

        storeNos.add(item.store_no);
        brandNos.add(item.brand_no);
        skuPromos.add(skuPromo);
        bonDates.add(item.bon_date);
      }
    });

    const arrStoreNos = Array.from(storeNos);
    const arrBrandNos = Array.from(brandNos);
    const arrSkuPromos = Array.from(skuPromos);
    const arrBonDates = Array.from(bonDates).map((d) => new Date(d));

    const eventMarginMap = new Map();
    const regularMarginMap = new Map();

    // ✅ Diubah: Pengecekan kondisi array yang lebih aman
    if (arrSkuPromos.length > 0 && arrStoreNos.length > 0 && arrBrandNos.length > 0) {
      const eventRows = await tx.manyOrNone(
        `SELECT DISTINCT ON (tgl, store_no, brand_id, sku_no)
                tgl, store_no, brand_id, sku_no, margin
         FROM event_margin
         WHERE tgl = ANY($1::date[]) 
           AND store_no = ANY($2) 
           AND brand_id = ANY($3) 
           AND sku_no = ANY($4)`,
        [arrBonDates, arrStoreNos, arrBrandNos, arrSkuPromos],
      );

      eventRows.forEach((row) => {
        const key = `${row.tgl}_${row.store_no}_${row.brand_id}_${row.sku_no}`;
        eventMarginMap.set(key, Number(row.margin) || 0);
      });

      const regularRows = await tx.manyOrNone(
        `SELECT DISTINCT ON (store_no, brand_id, sku_no)
                store_no, brand_id, sku_no, margin
         FROM margin_regular
         WHERE store_no = ANY($1) 
           AND brand_id = ANY($2) 
           AND sku_no = ANY($3)
         ORDER BY store_no, brand_id, sku_no, period DESC`,
        [arrStoreNos, arrBrandNos, arrSkuPromos],
      );

      regularRows.forEach((row) => {
        const key = `${row.store_no}_${row.brand_id}_${row.sku_no}`;
        regularMarginMap.set(key, Number(row.margin) || 0);
      });
    }

    const insertData = [];

    for (const varItem of items) {
      let varMargin_est = 0;
      let varMargin_final = 0;

      if (varItem.shrinkage === "DP") {
        varMargin_est = 100;
        varMargin_final = 100;
      } else {
        const skuPromo = varItem.sku_promo_adhoc && varItem.sku_promo_adhoc !== "000000" ? varItem.sku_promo_adhoc : varItem.sku_promo;

        const eventKey = `${varItem.bon_date}_${varItem.store_no}_${varItem.brand_no}_${skuPromo}`;
        const regularKey = `${varItem.store_no}_${varItem.brand_no}_${skuPromo}`;

        let cs_margin = 0;

        if (Number(varItem.discount_percentage) !== 0) {
          if (eventMarginMap.has(eventKey)) {
            cs_margin = eventMarginMap.get(eventKey);
          } else {
            cs_margin = regularMarginMap.get(regularKey) || 0;
          }
        } else {
          cs_margin = regularMarginMap.get(regularKey) || 0;
        }

        varMargin_est = cs_margin;
        varMargin_final = cs_margin;
      }

      const salesNett = Number(varItem.sales_nett) || 0;
      const varMarginvalue_est = salesNett * (varMargin_est / 100);
      const varMarginvalue_final = salesNett * (varMargin_final / 100);
      const varNettLessVat = Math.round(salesNett / taxPct);
      const varVat = salesNett - varNettLessVat;

      insertData.push({
        line_id: varItem.line_id,
        bon_id: varItem.bon_id,
        bon_date: varItem.bon_date,
        bon_time: varItem.bon_time,
        store_no: varItem.store_no,
        store_name: varItem.store_name,
        transaction_no: varItem.transaction_no,
        pos_code: varItem.pos_code,
        site_id: varItem.site_code,
        channel_id: varItem.channel,
        cashier_id: varItem.cashier_id,
        loyalty_member: varItem.loyalty_member,
        loyalty_id: varItem.loyalty_id,
        loyalty_name: varItem.loyalty_name,
        transaction_type: varItem.transaction_type,
        transaction_status: varItem.transaction_status,
        transaction_flag: varItem.transaction_flag,
        dept_no: varItem.dept_no,
        brand_no: varItem.brand_no,
        brand_name: varItem.brand_name,
        sku: varItem.sku,
        sku_promo: varItem.sku_promo,
        sku_promo_adhoc: varItem.sku_promo_adhoc,
        qty: varItem.qty,
        original_price: varItem.original_price,
        sales_price: varItem.sales_price,
        sales_gross: varItem.sales_gross,
        sales_nett: salesNett,
        vat: varVat,
        sales_nett_lessvat: varNettLessVat,
        staff_id: varItem.staff_id,
        staff_name: varItem.staff_name,
        discount_type: varItem.discount_type,
        discount_value: varItem.discount_value,
        discount_percentage: varItem.discount_percentage,
        margin_est: varMargin_est,
        margin_final: varMargin_final,
        marginvalue_est: varMarginvalue_est,
        marginvalue_final: varMarginvalue_final,
        flag: varItem.flag,
        remark: varItem.remark_item,
      });
    }

    if (insertData.length > 0) {
      const cs = new pgp.helpers.ColumnSet(
        [
          "line_id",
          "bon_id",
          "bon_date",
          "bon_time",
          "store_no",
          "store_name",
          "transaction_no",
          "pos_code",
          "site_id",
          "channel_id",
          "cashier_id",
          "loyalty_member",
          "loyalty_id",
          "loyalty_name",
          "transaction_type",
          "transaction_status",
          "transaction_flag",
          "dept_no",
          "brand_no",
          "brand_name",
          "sku",
          "sku_promo",
          "sku_promo_adhoc",
          "qty",
          "original_price",
          "sales_price",
          "sales_gross",
          "sales_nett",
          "vat",
          "sales_nett_lessvat",
          "staff_id",
          "staff_name",
          "discount_type",
          "discount_value",
          "discount_percentage",
          "margin_est",
          "margin_final",
          "marginvalue_est",
          "marginvalue_final",
          "flag",
          "remark",
        ],
        { table: "sumitem" },
      );

      let query = pgp.helpers.insert(insertData, cs);

      query += ` ON CONFLICT (line_id) DO UPDATE SET
            sales_nett = EXCLUDED.sales_nett,
            vat = EXCLUDED.vat,
            sales_nett_lessvat = EXCLUDED.sales_nett_lessvat,
            margin_est = EXCLUDED.margin_est,
            margin_final = EXCLUDED.margin_final,
            marginvalue_est = EXCLUDED.marginvalue_est,
            marginvalue_final = EXCLUDED.marginvalue_final,
            flag = EXCLUDED.flag`;
      await tx.none(query);
    }
  } catch (err) {
    throw err;
  }
}
