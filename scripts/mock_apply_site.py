from fastapi import FastAPI, Form
from fastapi.responses import HTMLResponse

app = FastAPI()

@app.get('/', response_class=HTMLResponse)
def index():
    return """
    <html><body>
    <h1>Mock Internship Application</h1>
    <form action='/apply' method='post'>
      <label>Full Name <input name='name' /></label><br/>
      <label>Email <input name='email' type='email' /></label><br/>
      <label>Phone <input name='phone' /></label><br/>
      <label>Location <input name='location' /></label><br/>
      <label>Education <textarea name='education'></textarea></label><br/>
      <label>Skills <textarea name='skills'></textarea></label><br/>
      <label>Why fit <textarea name='cover_letter'></textarea></label><br/>
      <button type='submit'>Submit application</button>
    </form>
    </body></html>
    """

@app.post('/apply', response_class=HTMLResponse)
def apply(name: str = Form(''), email: str = Form('')):
    return f"<html><body><h1 id='confirmation'>Application submitted</h1><p>Thank you {name} ({email}). Confirmation: MOCK-12345</p></body></html>"
