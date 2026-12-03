import pgPromise from "pg-promise";

const pgp = pgPromise();

export async function summaryPayments(tx, id, data_method) {
  try {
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
          B.approval_code, B.flag, D.remark_payment, A.edc_id
      FROM bonpayment B
      LEFT JOIN bon A ON B.bon_id = A.bon_id
      LEFT JOIN branch C ON A.store_no = C.branch_no
      LEFT JOIN flag_master D ON B.flag = D.flag_id 
      LEFT JOIN dm_rtlwk E ON A.bon_date = E.r_date
      WHERE B.bon_id = $1
        AND A.transaction_type NOT IN ('DEPOSIT')
        AND A.transaction_status = 'FINISH'
        AND B.flag NOT IN ('1', '2')
        AND A.pos_code NOT IN ('asd', 'qwe', 'zxc', 'T01', 'T02', 'fhy')
                                                    
      GROUP BY B.line_id, B.bon_id, A.bon_date, A.bon_time, E.r_day, E.r_week, E.r_month, E.r_year,
            A.store_no, C.branch_name, A.transaction_no, A.pos_code, A.site_code, A.site_name,
            A.channel_id, A.channel_name, A.cashier_id,A.loyalty_member, A.loyalty_id, 
            A.loyalty_name, A.transaction_type, A.transaction_status,A.transaction_flag, 
            B.method, B.code, B.card_no, B.amount, B.approval_code, B.flag, D.remark_payment, A.edc_id
`,
      [id],
    );

    if (!payments || payments.length === 0) {
      return;
    }

    const binCards = Array.from(
      new Set(
        payments
          .map((p) => {
            const cardNo = String(p.card_no || "").trim();
            if (!cardNo) return null;
            return cardNo.startsWith("9") ? cardNo.substring(0, 8) : cardNo.substring(0, 6);
          })
          .filter(Boolean),
      ),
    );

    let bankList = [];
    if (binCards.length > 0) {
      bankList = await tx.any(
        `SELECT bin_card, bank, keterangan, edc_id AS dmbank_edi, cconus 
         FROM dm_bank 
          WHERE bin_card = ANY($1) AND res IN ('1', '2')`,
        [binCards],
      );
    }

    const edcIds = Array.from(new Set(payments.map((p) => p.edc_id).filter(Boolean)));
    const storeNos = Array.from(new Set(payments.map((p) => p.store_no).filter(Boolean)));

    let ccOffusMap = new Map();
    if (edcIds.length > 0) {
      const offusRows = await tx.any(`SELECT edc_id, ccoffus FROM dm_bank WHERE edc_id = ANY($1) GROUP BY edc_id, ccoffus`, [edcIds]);
      offusRows.forEach((r) => ccOffusMap.set(r.edc_id, r.ccoffus));
    }

    let ccmasList = [];
    if (storeNos.length > 0) {
      ccmasList = await tx.any(
        `SELECT store_no, cc_no, cc_name, cb_no, cb_name, mdr 
     FROM dm_ccmas 
     WHERE store_no = ANY($1) 
     GROUP BY store_no, cc_no, cc_name, cb_no, cb_name, mdr`,
        [storeNos],
      );
    }

    const insertData = payments.map((gv) => {
      const amount0 = Number(gv.amount) || 0;
      const cardNo0 = String(gv.card_no || "").trim();
      const storeNo0 = String(gv.store_no || "").trim();
      const edcId0 = gv.edc_id;

      let bank0 = null;
      let keterangan0 = null;
      let dmbankEdi = null;
      let cconus0 = null;

      if (cardNo0) {
        const binCard = cardNo0.startsWith("9") ? cardNo0.substring(0, 8) : cardNo0.substring(0, 6);
        const bankRow = bankList.find((b) => b.bin_card === binCard);

        if (bankRow) {
          bank0 = bankRow.bank;
          keterangan0 = bankRow.keterangan;
          dmbankEdi = bankRow.dmbank_edi;
          cconus0 = bankRow.cconus;
        }
      }

      let cc_no0 = null;
      let cc_name0 = null;
      let cb_no0 = null;
      let cb_name0 = null;
      let mdr0 = 0;

      if (dmbankEdi !== null && dmbankEdi !== undefined) {
        let codeArcc = null;

        if (dmbankEdi !== edcId0) {
          codeArcc = ccOffusMap.get(edcId0) || null;
        } else {
          codeArcc = cconus0;
        }

        if (codeArcc) {
          const ccMatch = ccmasList.find((c) => String(c.store_no).trim() === storeNo0 && String(c.cc_no).trim() === String(codeArcc).trim());

          if (ccMatch) {
            cc_no0 = ccMatch.cc_no;
            cc_name0 = ccMatch.cc_name;
            cb_no0 = ccMatch.cb_no;
            cb_name0 = ccMatch.cb_name;
            mdr0 = Number(ccMatch.mdr) || 0;
          }
        }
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
        unit_id: null,
        unit_name: null,
        patner_id: null,
        patner_name: null,
        cashier_id: gv.cashier_id,
        loyalty_id: gv.loyalty_id,
        loyalty_member: gv.loyalty_member,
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
        cc_no: cc_no0,
        cc_name: cc_name0,
        cb_no: cb_no0,
        cb_name: cb_name0,
        mdr_percent: mdr0,
        mdr_value: mdrValue,
        amount_less_mdr: amtLessMdr,
      };
    });

    if (insertData.length > 0) {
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
          "unit_id",
          "unit_name",
          "patner_id",
          "patner_name",
          "cashier_id",
          "loyalty_id",
          "loyalty_member",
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
          "cc_no",
          "cc_name",
          "cb_no",
          "cb_name",
          "mdr_percent",
          "mdr_value",
          "amount_less_mdr",
        ],
        { table: "sumpayment" },
      );

      const query = pgp.helpers.insert(insertData, cs);
      await tx.none(query);
    }
  } catch (err) {
    throw err;
  }
}
