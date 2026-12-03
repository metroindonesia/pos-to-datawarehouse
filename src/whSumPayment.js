import pgPromise from "pg-promise";

const pgp = pgPromise();

export async function summaryPayments(tx, id, data_method) {
  try {
    const cleanStr = (val) => String(val || "").trim();

    const payments = await tx.query(
      `SELECT B.line_id, B.bon_id, A.bon_date, A.bon_time, E.r_day, E.r_week, E.r_month, E.r_year,
              A.store_no, C.branch_name AS store_name, A.transaction_no, A.pos_code, A.site_code AS site_id, 
              A.site_name, A.channel_id, A.channel_name, A.cashier_id, A.loyalty_member, A.loyalty_id, 
              A.loyalty_name, A.transaction_type, A.transaction_status, A.transaction_flag, B.method, B.code, B.card_no, 
              CASE 
                WHEN A.transaction_type = 'CANCEL' THEN B.amount * -1
                WHEN ((B.code = '16417') AND (B.amount > 0)) THEN B.amount * -1
                ELSE B.amount
              END AS amount,
              B.approval_code, B.flag, D.remark_payment, A.edc_id, dpm.ket_2 AS ket_card
       FROM bonpayment B
       LEFT JOIN bon A ON B.bon_id = A.bon_id
       LEFT JOIN branch C ON A.store_no = C.branch_no
       LEFT JOIN flag_master D ON B.flag = D.flag_id 
       LEFT JOIN dm_rtlwk E ON A.bon_date = E.r_date
       LEFT JOIN dm_payment_mst dpm ON B.code = dpm.kode 
       WHERE B.bon_id = $1
         AND A.transaction_type NOT IN ('DEPOSIT')
         AND A.transaction_status = 'FINISH'
         AND B.flag NOT IN ('1', '2')
         AND A.pos_code NOT IN ('asd', 'qwe', 'zxc', 'T01', 'T02', 'fhy')
       GROUP BY B.line_id, B.bon_id, A.bon_date, A.bon_time, E.r_day, E.r_week, E.r_month, E.r_year,
                A.store_no, C.branch_name, A.transaction_no, A.pos_code, A.site_code, A.site_name,
                A.channel_id, A.channel_name, A.cashier_id, A.loyalty_member, A.loyalty_id, 
                A.loyalty_name, A.transaction_type, A.transaction_status, A.transaction_flag, 
                B.method, B.code, B.card_no, B.amount, B.approval_code, B.flag, D.remark_payment, A.edc_id, dpm.ket_2`,
      [id],
    );

    if (!payments || payments.length === 0) {
      return;
    }

    const binCards = [];
    const edcIds = [];
    const storeNos = [];

    for (const p of payments) {
      const card = cleanStr(p.card_no);
      const ketCard = cleanStr(p.ket_card).toUpperCase();

      if (card) {
        if (ketCard === "CARD") {
          binCards.push(card.substring(0, 6));
        } else if (ketCard === "E-MONEY") {
          binCards.push(card.substring(0, 8));
        }
      }

      if (p.edc_id !== null && p.edc_id !== undefined) {
        edcIds.push(Number(p.edc_id));
      }
      if (p.store_no) {
        storeNos.push(cleanStr(p.store_no));
      }
    }

    const uniqueBinCards = Array.from(new Set(binCards));
    const uniqueEdcIds = Array.from(new Set(edcIds));
    const uniqueStoreNos = Array.from(new Set(storeNos));

    let dmBankList = [];
    if (uniqueBinCards.length > 0 || uniqueEdcIds.length > 0) {
      dmBankList = await tx.any(
        `SELECT bin_card, bank, keterangan, res, edc_id, cconus, ccoffus 
         FROM dm_bank 
         WHERE bin_card = ANY($1) OR edc_id = ANY($2) OR res IN ('4')`,
        [uniqueBinCards, uniqueEdcIds],
      );
    }

    let ccmasList = [];
    if (uniqueStoreNos.length > 0) {
      ccmasList = await tx.any(
        `SELECT store_no, cc_no, cc_name, cb_no, cb_name, mdr 
         FROM dm_ccmas 
         WHERE store_no = ANY($1) 
         GROUP BY store_no, cc_no, cc_name, cb_no, cb_name, mdr`,
        [uniqueStoreNos],
      );
    }

    const insertData = payments.map((gv) => {
      const amount0 = Number(gv.amount) || 0;
      const cardNo0 = cleanStr(gv.card_no);
      const storeNo0 = cleanStr(gv.store_no);
      const edcId0 = gv.edc_id !== null && gv.edc_id !== undefined ? Number(gv.edc_id) : null;
      const ketCard0 = cleanStr(gv.ket_card).toUpperCase();

      let bank0 = null;
      let keterangan0 = null;
      let res1 = null;
      let codeArcc = null;

      if (ketCard0 === "CARD") {
        const nocard0 = cardNo0.substring(0, 6);

        const bankMatch = dmBankList.find((b) => cleanStr(b.bin_card) === nocard0);

        if (bankMatch) {
          bank0 = bankMatch.bank;
          keterangan0 = bankMatch.keterangan;
          res1 = bankMatch.res;

          const cconusMatch = dmBankList.find((b) => cleanStr(b.bin_card) === nocard0 && Number(b.edc_id) === edcId0 && cleanStr(b.res) === cleanStr(res1));

          if (cconusMatch && cconusMatch.cconus) {
            codeArcc = cconusMatch.cconus;
          } else {
            
            if (edcId0 === 2) {
              const awalDigit = nocard0.substring(0, 1);
              const offusMatch = dmBankList.find((b) => cleanStr(b.res) === cleanStr(res1) && Number(b.edc_id) === edcId0 && cleanStr(b.bin_card).substring(0, 1) === awalDigit);
              codeArcc = offusMatch ? offusMatch.ccoffus : null;
            } else {
              const offusMatch = dmBankList.find((b) => cleanStr(b.res) === cleanStr(res1) && Number(b.edc_id) === edcId0);
              codeArcc = offusMatch ? offusMatch.ccoffus : null;
            }
          }
        }
      } else if (ketCard0 === "E-MONEY") {
        const nocard0 = cardNo0.substring(0, 8);

        const emoneyMatch = dmBankList.find((b) => cleanStr(b.res) === "4" && (cleanStr(b.bin_card) === nocard0 || Number(b.edc_id) === edcId0));

        if (emoneyMatch) {
          bank0 = emoneyMatch.bank;
          keterangan0 = emoneyMatch.keterangan;
          if (amount0 <= 100000) {
            codeArcc = emoneyMatch.cconus;
          } else {
            codeArcc = emoneyMatch.ccoffus;
          }
        }
      }

      let cc_name0 = null;
      let cb_no0 = null;
      let cb_name0 = null;
      let mdr0 = 0;
      let flagBin = Boolean(true);
      let descrBin = null;

      if (codeArcc) {
        const ccMatch = ccmasList.find((c) => cleanStr(c.store_no) === storeNo0 && cleanStr(c.cc_no) === cleanStr(codeArcc));

        if (ccMatch) {
          cc_name0 = ccMatch.cc_name;
          cb_no0 = ccMatch.cb_no;
          cb_name0 = ccMatch.cb_name;
          mdr0 = Number(ccMatch.mdr) || 0;
        }
      }

      if (!bank0 && gv.code === "24592") {
        flagBin = Boolean(false);
        descrBin = cardNo0.length < 6 ? "Manual Entry of Card Number" : "This BinCard is not Registered.";
      }

      const mdrValue = Math.round(amount0 * (mdr0 / 100));
      const amtLessMdr = amount0 - mdrValue;

      return {
        line_id: gv.line_id,
        bon_id: gv.bon_id,
        bon_date: gv.bon_date,
        bon_time: gv.bon_time,
        r_day: gv.r_day,
        r_week: gv.r_week,
        r_month: gv.r_month,
        r_year: gv.r_year,
        store_no: gv.store_no,
        store_name: gv.store_name,
        transaction_no: gv.transaction_no,
        pos_code: gv.pos_code,
        site_id: gv.site_id,
        site_name: gv.site_name,
        channel_id: gv.channel_id,
        channel_name: gv.channel_name,
        cashier_id: gv.cashier_id,
        loyalty_member: gv.loyalty_member,
        loyalty_id: gv.loyalty_id,
        loyalty_name: gv.loyalty_name,
        transaction_type: gv.transaction_type,
        transaction_status: gv.transaction_status,
        transaction_flag: gv.transaction_flag,
        method: gv.method,
        code: gv.code,
        card_no: gv.card_no,
        amount: amount0,
        approval_code: gv.approval_code,
        flag: gv.flag,
        remark: gv.remark_payment,
        bank: bank0,
        keterangan: keterangan0,
        edc_id: edcId0,
        cc_no: codeArcc,
        cc_name: cc_name0,
        cb_no: cb_no0,
        cb_name: cb_name0,
        mdr_percent: mdr0,
        mdr_value: mdrValue,
        flag_bin: flagBin,
        descr_bin: descrBin,
        amount_less_mdr: amtLessMdr,
      };
    });

    // 5. Bulk UPSERT ke Tabel sumpayment
    if (insertData.length > 0) {
      const uniqueInsertData = Array.from(
        insertData
          .reduce((map, item) => {
            map.set(item.line_id, item); // jika line_id sama, ambil record terakhir
            return map;
          }, new Map())
          .values(),
      );

      const cs = new pgp.helpers.ColumnSet(
        [
          "line_id",
          "bon_id",
          "bon_date",
          "bon_time",
          "r_day",
          "r_week",
          "r_month",
          "r_year",
          "store_no",
          "store_name",
          "transaction_no",
          "pos_code",
          "site_id",
          "site_name",
          "channel_id",
          "channel_name",
          "cashier_id",
          "loyalty_member",
          "loyalty_id",
          "loyalty_name",
          "transaction_type",
          "transaction_status",
          "transaction_flag",
          "method",
          "code",
          "card_no",
          "amount",
          "approval_code",
          "flag",
          "remark",
          "bank",
          "keterangan",
          "edc_id",
          "cc_no",
          "cc_name",
          "cb_no",
          "cb_name",
          "mdr_percent",
          "mdr_value",
          "flag_bin",
          "descr_bin",
          "amount_less_mdr",
        ],
        { table: "sumpayment" },
      );

      let insertQuery = pgp.helpers.insert(uniqueInsertData, cs);

      insertQuery += ` ON CONFLICT (line_id) DO UPDATE SET
        amount = EXCLUDED.amount,
        bank = EXCLUDED.bank,
        keterangan = EXCLUDED.keterangan,
        edc_id = EXCLUDED.edc_id,
        cc_no = EXCLUDED.cc_no,
        cc_name = EXCLUDED.cc_name,
        cb_no = EXCLUDED.cb_no,
        cb_name = EXCLUDED.cb_name,
        mdr_percent = EXCLUDED.mdr_percent,
        mdr_value = EXCLUDED.mdr_value,
        amount_less_mdr = EXCLUDED.amount_less_mdr,
        flag_bin = EXCLUDED.flag_bin, 
        descr_bin = EXCLUDED.descr_bin,
        flag = EXCLUDED.flag`;

      await tx.none(insertQuery);
    }
  } catch (err) {
    console.error("Error executing summaryPayments:", err);
    throw err;
  }
}
