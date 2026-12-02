// Field-name dictionary shared by the page script (fill.js) and the extension pages
(() => {
  const root = typeof self !== "undefined" ? self : window;
  if (root.ACFConcepts) return;

  // ---------- smart matching: synonyms, autocomplete hints, typos ----------
  const CONCEPTS = {
    firstname:   { label: "first name",     syn: ["firstname","namefirst","fname","givenname","forename","firstnm"], ac: ["given-name"] },
    middlename:  { label: "middle name",    syn: ["middlename","namemiddle","mname","middleinitial","middleinit"], ac: ["additional-name"] },
    lastname:    { label: "last name",      syn: ["lastname","namelast","lname","surname","familyname","lastnm"], ac: ["family-name"] },
    fullname:    { label: "full name",      syn: ["name","fullname","completename","yourname","applicantname","customername","contactname"], ac: ["name"] },
    email:       { label: "email",          syn: ["email","emailaddress","emailid","eaddress","emailadd"], ac: ["email"], types: ["email"] },
    phone:       { label: "phone",          syn: ["phone","phonenumber","phoneno","mobile","mobilenumber","mobileno","cellphone","cellnumber","contactnumber","contactno","telephone","telephonenumber","telno","tel"], ac: ["tel","tel-national"], types: ["tel"] },
    address:     { label: "address",        syn: ["address","streetaddress","address1","addressline1","addr","homeaddress","residentialaddress","street"], ac: ["street-address","address-line1"] },
    address2:    { label: "address line 2", syn: ["address2","addressline2","apartment","apt","suite"], ac: ["address-line2"] },
    barangay:    { label: "barangay",       syn: ["barangay","brgy"] },
    city:        { label: "city",           syn: ["city","town","municipality","cityortown","citymunicipality"], ac: ["address-level2"] },
    state:       { label: "state / province", syn: ["state","province","region","stateprovince","stateorprovince"], ac: ["address-level1"] },
    zip:         { label: "postal code",    syn: ["zip","zipcode","postal","postalcode","postcode"], ac: ["postal-code"] },
    country:     { label: "country",        syn: ["country","nation","countryregion"], ac: ["country","country-name"] },
    birthdate:   { label: "birth date",     syn: ["birthdate","dateofbirth","dob","birthday","bday","birthdaydate"], ac: ["bday"] },
    age:         { label: "age",            syn: ["age"] },
    gender:      { label: "gender",         syn: ["gender","sex"], ac: ["sex"] },
    civilstatus: { label: "civil status",   syn: ["civilstatus","maritalstatus","marital"] },
    nationality: { label: "nationality",    syn: ["nationality","citizenship"] },
    company:     { label: "company",        syn: ["company","companyname","organization","organisation","employer","businessname"], ac: ["organization"] },
    jobtitle:    { label: "job title",      syn: ["jobtitle","position","occupation","designation","profession"], ac: ["organization-title"] },
    username:    { label: "username",       syn: ["username","userid","loginname","handle"], ac: ["username"] },
    website:     { label: "website",        syn: ["website","websiteurl","url","homepage"], ac: ["url"], types: ["url"] },
    message:     { label: "message",        syn: ["message","comments","comment","remarks","notes","additionalinformation"] },
    subject:     { label: "subject",        syn: ["subject","topic"] },
    // clinic / vitals
    suffix:       { label: "name suffix",        syn: ["suffix","extname","namesuffix","extensionname","nameext"] },
    maidenlast:   { label: "maiden last name",   syn: ["maidenlname","maidenlastname","maidensurname","maidenlast"] },
    maidenfirst:  { label: "maiden first name",  syn: ["maidenfname","maidenfirstname","maidenfirst"] },
    maidenmiddle: { label: "maiden middle name", syn: ["maidenmname","maidenmiddlename","maidenmiddle"] },
    maidenext:    { label: "maiden name suffix", syn: ["maidenextname","maidensuffix","maidenext"] },
    bloodtype:    { label: "blood type",         syn: ["bloodtype","bloodtpye","bloodgroup"] },
    birthplace:   { label: "birth place",        syn: ["birthplace","placeofbirth"] },
    systolic:     { label: "systolic BP",        syn: ["systolic","sbp","bpsystolic","systolicbp"] },
    diastolic:    { label: "diastolic BP",       syn: ["diastolic","dbp","bpdiastolic","diastolicbp"] },
    heartrate:    { label: "heart rate",         syn: ["heartrate","hr","pulse","pulserate","cardiacrate"] },
    resprate:     { label: "respiratory rate",   syn: ["respiratoryrate","resprate","rr","respirationrate","respiration"] },
    height:       { label: "height",             syn: ["height","heightcm","ht"] },
    weight:       { label: "weight",             syn: ["weight","weightkg","wt"] },
    temperature:  { label: "temperature",        syn: ["temperature","temp","bodytemperature","bodytemp"] },
    bmi:          { label: "BMI",                syn: ["bmi","bodymassindex"] },
    complaint:    { label: "chief complaint",    syn: ["chiefcomplaint","chiefcomplain","chiefcomplaints","complaint"] },
    smoker:       { label: "smoker",             syn: ["smoker","smoking","smoke","issmoker"] },
    drinker:      { label: "alcohol drinker",    syn: ["drinker","adrinker","alcohol","alcoholdrinker","isadrinker"] },
    drugs:        { label: "illicit drug use",   syn: ["drug","drugs","druguser","illdruguser","illicitdrug","illicitdrugs"] },
    sexactive:    { label: "sexually active",    syn: ["sexuallyactive","issexuallyactive"] },
    doctor:       { label: "doctor",             syn: ["doctor","physician","attendingphysician","attendingdoctor"] },
    icd:          { label: "ICD code",           syn: ["icdcode","icd10","icd10code","diagnosiscode"] }
  };
  // never auto-match these by synonym (payment / security fields)
  const SENSITIVE = ["card","cardnumber","creditcard","cvv","cvc","ccnumber","iban","ssn","otp","captcha","securitycode","expiry","expiration"];

  // split "firstName", "first_name", "ctl00_txtFirstName" into words
  const tokens = s => (s || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

  // every run of up to 4 neighbouring words, joined: "enter your first name" -> "firstname", "yourfirst"…
  function runsOf(strs) {
    const runs = new Set();
    for (const s of strs) {
      const tk = tokens(s);
      for (let i = 0; i < tk.length; i++) {
        let acc = "";
        for (let j = i; j < tk.length && j < i + 4; j++) { acc += tk[j]; runs.add(acc); }
      }
    }
    return runs;
  }

  // words that mean "this is about someone else": a "Mother's first name" field is not the patient's first name
  const QUALIFIERS = new Set(["mother", "father", "spouse", "guardian", "emergency", "informant", "relative", "sibling", "child",
    "parent", "referring", "maiden", "husband", "wife", "partner", "kin", "nok"]);
  const synQual = syn => [...QUALIFIERS].some(q => syn.includes(q));

  // which concept(s) fit best? (longest synonym wins, so "email address" is email, not address)
  function scoreConcepts(runs, ac, itype, isText, nTok, hasQual) {
    const score = new Map(), via = new Map();
    const bump = (c, sc, how) => { if (sc > (score.get(c) || 0)) { score.set(c, sc); via.set(c, how); } };
    for (const [c, def] of Object.entries(CONCEPTS)) {
      if (def.ac && def.ac.some(x => ac.includes(x))) bump(c, 100, "autocomplete");
      if (isText && !hasQual && def.types && def.types.includes(itype)) bump(c, 90, "type");
      for (const syn of def.syn) if (runs.has(syn) && (syn.length > 4 || !nTok || nTok <= 2) && (!hasQual || synQual(syn))) bump(c, syn.length, "synonym");   // short words need a short field name
    }
    const max = Math.max(0, ...score.values());
    const win = new Set([...score].filter(([, v]) => v === max).map(([c]) => c));
    return { win, via };
  }


  // For a rule key / Excel column header: a synonym only counts when it covers most of the header,
  // so ONSET_SEX_IC is not "sex", MENOPAUSE_AGE is not "age" and MED_NAME is not "name".
  const KEY_IGNORE = new Set(["px", "p", "pat", "patient", "mem", "member", "txt", "tbx", "ddl", "rdo", "chk", "fld", "field",
    "is", "are", "the", "of", "your", "please", "enter", "select", "a", "an"]);
  function keyWin(key) {
    const tk = tokens(key).filter(t => !KEY_IGNORE.has(t));
    if (!tk.length) return new Set();
    const keyQual = tk.some(w => QUALIFIERS.has(w));
    const best = new Map();                                  // concept -> { sc: synonym length, cover: share of header words }
    for (let i = 0; i < tk.length; i++) {
      let acc = "";
      for (let j = i; j < tk.length && j < i + 4; j++) {
        acc += tk[j];
        for (const [c, def] of Object.entries(CONCEPTS)) {
          if (!def.syn.includes(acc)) continue;
          if (keyQual && !synQual(acc)) continue;          // "mother's first name" is not the generic first name
          const b = best.get(c);
          if (!b || acc.length > b.sc) best.set(c, { sc: acc.length, cover: (j - i + 1) / tk.length });
        }
      }
    }
    const good = [...best].filter(([, b]) => b.cover >= 0.6);
    if (!good.length) return new Set();
    const max = Math.max(...good.map(([, b]) => b.sc));
    return new Set(good.filter(([, b]) => b.sc === max).map(([c]) => c));
  }

  // which concept does a column header / field name look like? (label or null)
  const guess = key => {
    const c = [...keyWin(key)][0];
    return c ? CONCEPTS[c].label : null;
  };
  root.ACFConcepts = { CONCEPTS, SENSITIVE, KEY_IGNORE, QUALIFIERS, tokens, runsOf, scoreConcepts, keyWin, guess };
})();
