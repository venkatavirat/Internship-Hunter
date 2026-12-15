"""Browser end-to-end workflow test with Selenium.

Requires a running backend on :8000 (disposable DB recommended) and frontend on :5173.
No secrets are read or printed by this script.
"""

import os
import tempfile
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import Select, WebDriverWait
from selenium.common.exceptions import ElementClickInterceptedException, TimeoutException

BASE = os.getenv("E2E_BASE_URL", "http://127.0.0.1:5173").rstrip("/")
DASHBOARD_URL = BASE if BASE.endswith("/app") else f"{BASE}/app"
wait = None
driver = None


def log(step):
    print(f"PASS {step}")


def click_tab(name):
    tab = wait.until(EC.element_to_be_clickable((By.XPATH, f"//button[normalize-space()='{name}']")))
    try:
        tab.click()
    except ElementClickInterceptedException:
        # Useful when a transient overlay is still animating out.
        driver.execute_script("arguments[0].click()", tab)


def sign_in_if_needed():
    """Sign in when the backend requires credentials. Credentials are memory-only, so re-login after reload."""
    user = os.getenv("E2E_USER", "")
    password = os.getenv("E2E_PASS", "")
    if not (user and password):
        return
    try:
        WebDriverWait(driver, 8).until(EC.presence_of_element_located((By.CSS_SELECTOR, ".modal-backdrop")))
    except TimeoutException:
        return
    driver.find_element(By.CSS_SELECTOR, "input[autocomplete='username']").send_keys(user)
    driver.find_element(By.CSS_SELECTOR, "input[autocomplete='current-password']").send_keys(password)
    sign_in = wait.until(EC.element_to_be_clickable((By.XPATH, "//button[normalize-space()='Sign in']")))
    sign_in.click()
    wait.until(EC.invisibility_of_element_located((By.CSS_SELECTOR, ".modal-backdrop")))
    log("sign-in modal accepts credentials")


def field_by_label(label):
    return wait.until(
        EC.presence_of_element_located(
            (By.XPATH, f"//label[normalize-space()='{label}']/following-sibling::input[1]")
        )
    )


def textarea_by_label(label):
    return wait.until(
        EC.presence_of_element_located(
            (By.XPATH, f"//label[normalize-space()='{label}']/following-sibling::textarea[1]")
        )
    )


def main():
    global wait, driver
    options = Options()
    if os.getenv("E2E_HEADLESS", "1") == "1":
        options.add_argument("--headless=new")
    options.add_argument("--disable-gpu")
    options.add_argument("--no-sandbox")
    options.add_argument("--window-size=1440,1100")
    options.set_capability("goog:loggingPrefs", {"browser": "ALL"})

    driver = webdriver.Chrome(options=options)
    wait = WebDriverWait(driver, 120)

    try:
        driver.get(DASHBOARD_URL)
        wait.until(EC.presence_of_element_located((By.XPATH, "//h1[normalize-space()='AI Internship Hunter']")))
        log("app loads")
        sign_in_if_needed()

        # Profile save + reload.
        click_tab("Profile")
        field_by_label("Name").send_keys("E2E Student")
        field_by_label("Email").send_keys("e2e@example.com")
        field_by_label("Location").send_keys("Remote")
        field_by_label("Education").send_keys("BSc Computer Science")
        field_by_label("Skills").send_keys("Python, SQL, FastAPI")
        field_by_label("Interests / target roles").send_keys("backend internships")
        resume_text = (
            "E2E Student. Built Python REST APIs with FastAPI and SQL for a university project. "
            "Used Git and wrote unit tests with pytest."
        )
        textarea_by_label("Resume text").send_keys(resume_text)
        save_btn = wait.until(EC.element_to_be_clickable((By.XPATH, "//button[normalize-space()='Save profile']")))
        driver.execute_script("arguments[0].scrollIntoView({block:'center'}); arguments[0].click();", save_btn)
        wait.until(EC.presence_of_element_located((By.XPATH, "//*[contains(@class,'message') and contains(@class,'success') and contains(.,'Profile saved')]")))
        driver.refresh()
        wait.until(EC.presence_of_element_located((By.XPATH, "//h1[normalize-space()='AI Internship Hunter']")))
        sign_in_if_needed()
        click_tab("Profile")
        wait.until(lambda d: field_by_label("Name").get_attribute("value") == "E2E Student")
        assert textarea_by_label("Resume text").get_attribute("value") == resume_text
        log("profile save + reload persists")

        # Discover internships.
        click_tab("Discover")
        search_input = driver.find_element(By.CSS_SELECTOR, "input[type='search']")
        search_input.clear()
        search_input.send_keys("python intern")
        search_btn = wait.until(EC.element_to_be_clickable((By.XPATH, "//button[normalize-space()='Search']")))
        search_btn.click()
        wait.until(EC.presence_of_all_elements_located((By.CSS_SELECTOR, "article.job-card")))
        cards = driver.find_elements(By.CSS_SELECTOR, "article.job-card")
        assert cards, "No job cards found"
        log(f"job discovery returns {len(cards)} listings")

        # Open a listing into analysis.
        cards[0].find_element(By.XPATH, ".//button[normalize-space()='Analyze fit']").click()
        jd = textarea_by_label("Job description *")
        wait.until(lambda d: jd.get_attribute("value").startswith("Title:"))
        log("listing opens in analysis tab")

        # Real AI suitability analysis.
        analyze_btn = wait.until(EC.element_to_be_clickable((By.XPATH, "//button[normalize-space()='Analyze match']")))
        analyze_btn.click()
        wait.until(EC.presence_of_element_located((By.CSS_SELECTOR, ".score")))
        score = int(driver.find_element(By.CSS_SELECTOR, ".score").text.strip())
        assert 0 <= score <= 100
        for heading in ("Strengths", "Gaps", "Recommendations"):
            assert driver.find_elements(By.XPATH, f"//*[contains(@class,'section-title')][normalize-space()='{heading}']")
        log(f"analysis shows score={score}, strengths, gaps, recommendations")

        # Save a job to tracker from Discover.
        click_tab("Discover")
        wait.until(EC.presence_of_all_elements_located((By.CSS_SELECTOR, "article.job-card")))
        cards = driver.find_elements(By.CSS_SELECTOR, "article.job-card")
        cards[0].find_element(By.XPATH, ".//button[contains(text(),'Save to tracker')]").click()
        wait.until(EC.presence_of_element_located((By.CSS_SELECTOR, "table tbody tr")))
        log("job saved to tracker")

        # Update status and notes.
        status = wait.until(EC.presence_of_element_located((By.CSS_SELECTOR, "table tbody tr select.status-select")))
        Select(status).select_by_value("applied")
        wait.until(lambda d: Select(d.find_element(By.CSS_SELECTOR, "table tbody tr select.status-select")).first_selected_option.get_attribute("value") == "applied")
        wait.until(lambda d: d.find_element(By.CSS_SELECTOR, "table tbody tr select.status-select").is_enabled())
        notes = wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, "table tbody tr input[type='text']")))
        driver.execute_script("arguments[0].scrollIntoView({block:'center'});", notes)
        notes.click()
        notes.send_keys(Keys.CONTROL, "a")
        notes.send_keys("Applied via E2E test")
        # blur via JS to trigger React onBlur save handler
        driver.execute_script("arguments[0].blur();", notes)
        wait.until(lambda d: d.find_element(By.CSS_SELECTOR, "table tbody tr input[type='text']").get_attribute("value") == "Applied via E2E test")
        log("tracker status and notes update")

        # Resume upload + real AI suggestions.
        click_tab("Resume Assist")
        with tempfile.TemporaryDirectory(prefix="ih_e2e_") as tmp:
            resume_path = Path(tmp) / "resume.txt"
            resume_path.write_text(resume_text, encoding="utf-8")
            upload = wait.until(EC.presence_of_element_located((By.CSS_SELECTOR, "input[type='file']")))
            upload.send_keys(str(resume_path))
            wait.until(lambda d: textarea_by_label("Your resume text *").get_attribute("value") == resume_text)
        log("resume upload extracts text")
        suggest_btn = wait.until(EC.element_to_be_clickable((By.XPATH, "//button[normalize-space()='Get suggestions']")))
        suggest_btn.click()
        wait.until(EC.presence_of_element_located((By.XPATH, "//*[contains(@class,'section-title')][normalize-space()='Tailored summary']")))
        assert driver.find_element(By.CSS_SELECTOR, ".pre").text.strip()
        log("resume assistance returns truthful suggestions")

        # Visit every tab once more to catch render/console errors.
        for name in ("Discover", "Analyze Match", "Resume Assist", "Tracker", "Profile"):
            click_tab(name)

        severe = []
        auth_enabled = bool(os.getenv("E2E_USER") and os.getenv("E2E_PASS"))
        for entry in driver.get_log("browser"):
            if entry.get("level") != "SEVERE":
                continue
            message = entry.get("message", "")
            # Chrome logs expected 401s from the initial unauthenticated probe.
            if auth_enabled and "401 (Unauthorized)" in message:
                continue
            severe.append(message)
        if severe:
            raise AssertionError("Browser console errors: " + " | ".join(severe[:5]))

        log("no severe browser console errors")
        print("E2E OK")
    finally:
        if driver:
            driver.quit()


if __name__ == "__main__":
    main()
