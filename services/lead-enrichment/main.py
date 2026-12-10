from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
import requests
import re
from typing import Optional, List
from urllib.parse import quote_plus, urlparse

app = FastAPI(title="Enrichment API", version="1.1.1")

JINA_API_URL = "https://s.jina.ai/"

# Email and Phone regex patterns
EMAIL_PATTERN = re.compile(
    r'\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b'
)

# FIXED: Use non-capturing groups (?:...) so findall returns the FULL number
PHONE_PATTERN = re.compile(
    r'(?:(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4})'
)


class SearchRequest(BaseModel):
    business_name: str
    business_website: Optional[str] = None
    city_name: Optional[str] = None
    jina_api_key: str


class FullResponse(BaseModel):
    email: Optional[str] = None
    phone_number: Optional[str] = None
    confidence: Optional[str] = None
    source_url: Optional[str] = None


class PhoneResponse(BaseModel):
    phone_number: Optional[str] = None
    confidence: Optional[str] = None
    source_url: Optional[str] = None


def is_valid_website(website: Optional[str]) -> bool:
    """Check if website is a valid URL format."""
    if not website or not website.strip():
        return False
    
    website = website.strip()
    try:
        result = urlparse(website)
        if result.scheme in ['http', 'https']:
            return bool(result.netloc)
        elif not result.scheme and result.netloc:
            return bool(result.netloc and '.' in result.netloc)
        return False
    except Exception:
        return False


def extract_emails(text: str) -> List[str]:
    """Extract all email addresses from text."""
    if not text:
        return []
    return EMAIL_PATTERN.findall(text.lower())


def extract_phones(text: str) -> List[str]:
    """Extract all phone numbers from text."""
    if not text:
        return []
    # findall returns full match because groups are non-capturing
    matches = PHONE_PATTERN.findall(text)
    return [m.strip() for m in matches if len(re.sub(r'\D', '', m)) >= 10]


def calculate_relevance_score(item_text: str, business_name: str, city_name: Optional[str], context: str) -> float:
    """Enhanced scoring for any piece of info (email or phone)."""
    score = 0.0
    text_lower = item_text.lower()
    business_lower = business_name.lower()
    city_lower = city_name.lower() if city_name else ""
    context_lower = context.lower()
    
    # 1. Full Business Name Proximity
    if business_lower in context_lower:
        pos = context_lower.find(text_lower)
        b_pos = context_lower.find(business_lower)
        if pos != -1 and b_pos != -1:
            dist = abs(pos - b_pos)
            if dist < 50: score += 25.0
            elif dist < 200: score += 12.0
            
    # 2. Individual Keywords Match (Handle LLC, Inc, etc)
    business_words = [w for w in re.split(r'\W+', business_lower) if len(w) > 2 and w not in ['llc', 'inc', 'corp', 'limited']]
    keyword_matches = 0
    min_dist = 9999
    
    for word in business_words:
        if word in context_lower:
            keyword_matches += 1
            w_pos = context_lower.find(word)
            item_pos = context_lower.find(text_lower)
            if w_pos != -1 and item_pos != -1:
                min_dist = min(min_dist, abs(w_pos - item_pos))
                
    if keyword_matches > 0:
        score += (keyword_matches * 5.0)
        if min_dist < 100: score += 10.0
            
    # 3. Proximity to city name
    if city_lower and city_lower in context_lower:
        pos = context_lower.find(text_lower)
        c_pos = context_lower.find(city_lower)
        if pos != -1 and c_pos != -1:
            dist = abs(pos - c_pos)
            if dist < 100: score += 10.0
            
    return score


def calculate_email_score(email: str, business_name: str, city_name: Optional[str], context: str) -> float:
    """Calculate a relevance score for an email address."""
    score = calculate_relevance_score(email, business_name, city_name, context)
    
    email_lower = email.lower()
    business_lower = business_name.lower()
    email_domain = email_lower.split('@')[1] if '@' in email_lower else ""
    
    # Domain matches any part of business name
    business_words = [w for w in re.split(r'\W+', business_lower) if len(w) > 2]
    for word in business_words:
        if word in email_domain: score += 15.0
    
    generic_domains = ['gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'aol.com']
    if email_domain in generic_domains: score -= 5.0
    elif email_domain.endswith('.com'): score += 3.0
    
    return score


def search_jina_api(business_name: str, jina_api_key: str, business_website: Optional[str] = None, city_name: Optional[str] = None, search_type: str = "full") -> dict:
    """Make request to Jina Search API."""
    if search_type == "phone":
        query = f'{business_name} "phone number"'
    else:
        query_parts = [business_name]
        if city_name: query_parts.append(city_name)
        if is_valid_website(business_website):
            try:
                parsed = urlparse(business_website.strip()) # type: ignore
                domain = parsed.netloc or parsed.path.split('/')[0]
                if domain.startswith('www.'): domain = domain[4:]
                query_parts.append(domain)
            except Exception: pass
        query_parts.append("contact email phone number")
        query = " ".join(query_parts)
    
    encoded_query = quote_plus(query)
    url = f"{JINA_API_URL}?q={encoded_query}"
    
    headers = {
        "Accept": "application/json",
        "Authorization": f"Bearer {jina_api_key}",
        "X-Respond-With": "no-content"
    }
    
    try:
        response = requests.get(url, headers=headers, timeout=30)
        response.raise_for_status()
        return response.json()
    except requests.exceptions.RequestException as e:
        raise HTTPException(status_code=500, detail=f"Jina API request failed: {str(e)}")


def find_best_results(business_name: str, city_name: Optional[str], jina_response: dict, filter_type: str = "full") -> Optional[dict]:
    """Process Jina API response to find the best matching info."""
    if not jina_response.get("data"):
        return None
    
    email_candidates = []
    phone_candidates = []
    
    for item in jina_response["data"]:
        text_fields = [item.get("title", ""), item.get("description", ""), item.get("content", ""), item.get("url", "")]
        combined_text = " ".join(text_fields)
        
        if filter_type in ["full", "email"]:
            emails = extract_emails(combined_text)
            for email in emails:
                score = calculate_email_score(email, business_name, city_name, combined_text)
                email_candidates.append({"email": email, "score": score, "source_url": item.get("url", "")})
            
        if filter_type in ["full", "phone"]:
            phones = extract_phones(combined_text)
            for phone in phones:
                score = calculate_relevance_score(phone, business_name, city_name, combined_text)
                phone_candidates.append({"phone": phone, "score": score, "source_url": item.get("url", "")})
    
    if not email_candidates and not phone_candidates:
        return None
    
    best_email = sorted(email_candidates, key=lambda x: x["score"], reverse=True)[0] if email_candidates else None
    best_phone = sorted(phone_candidates, key=lambda x: x["score"], reverse=True)[0] if phone_candidates else None
        
    email_score = best_email["score"] if best_email else 0.0
    phone_score = best_phone["score"] if best_phone else 0.0
    final_max_score = max(email_score, phone_score)
    
    confidence = "none"
    if final_max_score >= 20: confidence = "high"
    elif final_max_score >= 10: confidence = "medium"
    elif final_max_score > 0: confidence = "low"
    
    if filter_type == "phone":
        return {
            "phone_number": best_phone["phone"] if best_phone else None,
            "confidence": confidence,
            "source_url": best_phone["source_url"] if best_phone else None
        }
    
    return {
        "email": best_email["email"] if best_email else None,
        "phone_number": best_phone["phone"] if best_phone else None,
        "confidence": confidence,
        "source_url": best_email["source_url"] if best_email else (best_phone["source_url"] if best_phone else None)
    }


@app.get("/")
async def root():
    return {"message": "Enrichment API", "version": "1.1.1"}


@app.post("/enrich", response_model=FullResponse)
async def enrich_full(request: SearchRequest):
    """Enrich both email and phone."""
    if not request.business_name or not request.business_name.strip():
        raise HTTPException(status_code=400, detail="business_name is required")
    website = request.business_website if is_valid_website(request.business_website) else None
    city = request.city_name.strip() if request.city_name else None
    jina_response = search_jina_api(request.business_name.strip(), request.jina_api_key.strip(), website, city, search_type="full")
    result = find_best_results(request.business_name.strip(), city, jina_response, filter_type="full")
    if not result: return FullResponse(email=None, phone_number=None, confidence="none", source_url=None)
    return FullResponse(**result)


@app.post("/enrich-phone", response_model=PhoneResponse)
async def enrich_phone(request: SearchRequest):
    """Enrich only phone number."""
    if not request.business_name or not request.business_name.strip():
        raise HTTPException(status_code=400, detail="business_name is required")
    website = request.business_website if is_valid_website(request.business_website) else None
    city = request.city_name.strip() if request.city_name else None
    jina_response = search_jina_api(request.business_name.strip(), request.jina_api_key.strip(), website, city, search_type="phone")
    result = find_best_results(request.business_name.strip(), city, jina_response, filter_type="phone")
    if not result: return PhoneResponse(phone_number=None, confidence="none", source_url=None)
    return PhoneResponse(**result)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
