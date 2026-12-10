"""Create an explicitly labeled sample account; never mix samples with real users."""
import datetime as dt
import secrets
import json
from pathlib import Path


def populate(con, uid, stamp):
    from wellness_store import save_targets
    history = json.loads(Path(__file__).with_name('demo_history.json').read_text())
    con.executemany("""INSERT INTO entries(user_id,date,meal,name,grams,calories,protein,carbs,fat,
                        source,quantity,unit,created_at,updated_at)
                        VALUES(?,?,?,?,?,?,?,?,?,'Demo sample · built-in nutrition reference',?,'g',?,?)""",
                    ((uid,*row,row[3],stamp,stamp) for row in history['entries']))
    con.executemany("""INSERT INTO body_measurements(user_id,date,weight_kg,body_fat,waist_cm,notes)
                       VALUES(?,?,?,?,?,'Demo sample · fictional measurement') ON CONFLICT(user_id,date) DO NOTHING""",
                    ((uid,*row) for row in history['weights']))
    save_targets(con, uid, dict(calories=2000, protein=100, carbs=250, fat=65),
                 history['entries'][0][0], proposal={'method':'Fictional demo targets'})


def main():
    import app
    email='demo@nutritrack.local'
    with app.connect() as con:
        if con.execute('SELECT id FROM users WHERE email=?',(email,)).fetchone():
            print('Demo account already exists. Existing data and password were preserved.')
            print('Use your previously generated password, or create a new regular account.')
            return
        password='Demo-'+secrets.token_urlsafe(9)
        stamp=dt.datetime.now(dt.timezone.utc).isoformat()
        uid=con.execute('INSERT INTO users(email,name,password,created_at) VALUES (?,?,?,?)',(email,'Demo User',app.password_hash(password),stamp)).lastrowid
        con.execute('INSERT INTO goals(user_id) VALUES (?)',(uid,))
        populate(con, uid, stamp)
    print('Sample diary created for demonstration only.')
    print('Email:',email)
    print('Password:',password)
    print('This generated demo password is shown only once; keep it for your recording.')


if __name__=='__main__': main()
