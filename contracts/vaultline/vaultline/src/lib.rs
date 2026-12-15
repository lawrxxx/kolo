//! Vaultline: non-custodial obligation vaults with a 30% emergency self-advance.
//!
//! A user locks a stablecoin for a known future bill. The funds sit in a yield
//! strategy until `unlock_timestamp`. Before then the owner may draw up to 30%
//! of their own deposited principal; yield earned on the whole deposit is
//! applied to that advance first, so only the remainder is owed in cash.
#![no_std]

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    panic_with_error, token, vec, Address, Env, IntoVal, String, Symbol, Vec,
};

#[cfg(test)]
mod test;

/// Share of deposited principal that may be drawn as an advance, in percent.
pub const ADVANCE_CAP_PCT: i128 = 30;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    VaultNotFound = 3,
    InvalidAmount = 4,
    ExceedsEmergencyCap = 5,
    VaultStillLocked = 6,
    VaultSettled = 7,
    InvalidUnlockTime = 8,
    ArithmeticOverflow = 9,
    NothingToRepay = 10,
    InvalidName = 11,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Vault {
    pub id: u64,
    pub owner: Address,
    pub beneficiary: Address,
    pub token: Address,
    pub name: String,
    pub target_amount: i128,
    pub principal_deposited: i128,
    pub yield_shares: i128,
    pub advance_drawn: i128,
    pub unlock_timestamp: u64,
    pub is_settled: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultView {
    pub id: u64,
    pub owner: Address,
    pub beneficiary: Address,
    pub token: Address,
    pub name: String,
    pub target_amount: i128,
    pub principal_deposited: i128,
    pub yield_shares: i128,
    pub advance_drawn: i128,
    pub unlock_timestamp: u64,
    pub is_settled: bool,
    /// Underlying value of the vault's shares right now.
    pub current_value: i128,
    /// current_value minus principal still in the vault (never negative).
    pub accrued_yield: i128,
    /// How much more can be drawn as an advance right now.
    pub available_advance_cap: i128,
    /// Cash needed to clear the advance after applying accrued yield.
    pub net_repayment_due: i128,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
    Adapter,
    Asset,
    NextId,
    Vault(u64),
    UserVaults(Address),
}

#[contractevent(topics = ["vault_created"])]
pub struct VaultCreated {
    #[topic]
    pub vault_id: u64,
    #[topic]
    pub owner: Address,
    pub beneficiary: Address,
    pub name: String,
    pub target_amount: i128,
    pub unlock_timestamp: u64,
}

#[contractevent(topics = ["deposited"])]
pub struct Deposited {
    #[topic]
    pub vault_id: u64,
    pub amount: i128,
    pub shares: i128,
}

#[contractevent(topics = ["advance_drawn"])]
pub struct AdvanceDrawn {
    #[topic]
    pub vault_id: u64,
    pub amount: i128,
    pub total_drawn: i128,
}

#[contractevent(topics = ["advance_repaid"])]
pub struct AdvanceRepaid {
    #[topic]
    pub vault_id: u64,
    pub yield_credit: i128,
    pub cash_paid: i128,
    pub remaining_advance: i128,
}

#[contractevent(topics = ["yield_accrued"])]
pub struct YieldAccrued {
    #[topic]
    pub vault_id: u64,
    pub amount: i128,
}

#[contractevent(topics = ["disbursed"])]
pub struct Disbursed {
    #[topic]
    pub vault_id: u64,
    pub beneficiary: Address,
    pub amount: i128,
    pub unpaid_advance: i128,
}

/// Client for any strategy that implements the Vaultline yield interface.
#[allow(dead_code)]
#[contractclient(name = "StrategyClient")]
pub trait YieldStrategy {
    fn deposit(env: Env, from: Address, amount: i128) -> i128;
    fn withdraw(env: Env, owner: Address, to: Address, shares: i128) -> i128;
    fn withdraw_assets(env: Env, owner: Address, to: Address, assets: i128) -> i128;
    fn preview_assets(env: Env, shares: i128) -> i128;
    fn preview_shares_ceil(env: Env, assets: i128) -> i128;
    fn total_assets(env: Env) -> i128;
    fn total_shares(env: Env) -> i128;
    fn shares_of(env: Env, owner: Address) -> i128;
    fn asset(env: Env) -> Address;
}

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND: u32 = 120 * DAY_LEDGERS;

fn fail(env: &Env, e: Error) -> ! {
    panic_with_error!(env, e)
}

fn add(env: &Env, a: i128, b: i128) -> i128 {
    a.checked_add(b).unwrap_or_else(|| fail(env, Error::ArithmeticOverflow))
}

fn sub(env: &Env, a: i128, b: i128) -> i128 {
    a.checked_sub(b).unwrap_or_else(|| fail(env, Error::ArithmeticOverflow))
}

fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

fn adapter(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Adapter)
        .unwrap_or_else(|| fail(env, Error::NotInitialized))
}

fn admin(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .unwrap_or_else(|| fail(env, Error::NotInitialized))
}

fn load(env: &Env, id: u64) -> Vault {
    let key = DataKey::Vault(id);
    let v: Vault = env
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| fail(env, Error::VaultNotFound));
    env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    v
}

fn save(env: &Env, v: &Vault) {
    let key = DataKey::Vault(v.id);
    env.storage().persistent().set(&key, v);
    env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
}

fn cap_total(env: &Env, principal: i128) -> i128 {
    principal
        .checked_mul(ADVANCE_CAP_PCT)
        .and_then(|x| x.checked_div(100))
        .unwrap_or_else(|| fail(env, Error::ArithmeticOverflow))
}

/// Moves `amount` already held by this contract into the strategy, returning
/// the shares minted. The strategy pulls the tokens from us, so we authorize
/// that nested token transfer explicitly.
fn deposit_to_strategy(env: &Env, token_addr: &Address, amount: i128) -> i128 {
    let me = env.current_contract_address();
    let strat = adapter(env);
    env.authorize_as_current_contract(vec![
        env,
        InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext {
                contract: token_addr.clone(),
                fn_name: Symbol::new(env, "transfer"),
                args: (me.clone(), strat.clone(), amount).into_val(env),
            },
            sub_invocations: vec![env],
        }),
    ]);
    StrategyClient::new(env, &strat).deposit(&me, &amount)
}

fn view_of(env: &Env, v: Vault) -> VaultView {
    let strat = StrategyClient::new(env, &adapter(env));
    let current_value = if v.yield_shares > 0 {
        strat.preview_assets(&v.yield_shares)
    } else {
        0
    };
    let principal_in_vault = sub(env, v.principal_deposited, v.advance_drawn);
    let accrued_yield = (current_value - principal_in_vault).max(0);
    let cap = cap_total(env, v.principal_deposited);
    let available = if v.is_settled {
        0
    } else {
        (cap - v.advance_drawn).max(0)
    };
    let net_due = (v.advance_drawn - accrued_yield).max(0);
    VaultView {
        id: v.id,
        owner: v.owner,
        beneficiary: v.beneficiary,
        token: v.token,
        name: v.name,
        target_amount: v.target_amount,
        principal_deposited: v.principal_deposited,
        yield_shares: v.yield_shares,
        advance_drawn: v.advance_drawn,
        unlock_timestamp: v.unlock_timestamp,
        is_settled: v.is_settled,
        current_value,
        accrued_yield,
        available_advance_cap: available,
        net_repayment_due: net_due,
    }
}

#[contract]
pub struct VaultlineContract;

#[contractimpl]
impl VaultlineContract {
    pub fn initialize(env: Env, admin: Address, yield_adapter: Address) {
        if env.storage().instance().has(&DataKey::Adapter) {
            fail(&env, Error::AlreadyInitialized)
        }
        admin.require_auth();
        let asset = StrategyClient::new(&env, &yield_adapter).asset();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Adapter, &yield_adapter);
        env.storage().instance().set(&DataKey::Asset, &asset);
        env.storage().instance().set(&DataKey::NextId, &1u64);
        bump_instance(&env);
    }

    pub fn create_vault(
        env: Env,
        owner: Address,
        beneficiary: Address,
        token: Address,
        name: String,
        target_amount: i128,
        unlock_timestamp: u64,
    ) -> u64 {
        owner.require_auth();
        let asset: Address = env
            .storage()
            .instance()
            .get(&DataKey::Asset)
            .unwrap_or_else(|| fail(&env, Error::NotInitialized));
        // The strategy holds one asset; a vault in any other token could not be deposited.
        if token != asset {
            fail(&env, Error::InvalidAmount)
        }
        if target_amount <= 0 {
            fail(&env, Error::InvalidAmount)
        }
        if name.len() == 0 || name.len() > 64 {
            fail(&env, Error::InvalidName)
        }
        if unlock_timestamp <= env.ledger().timestamp() {
            fail(&env, Error::InvalidUnlockTime)
        }
        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(1);
        env.storage().instance().set(&DataKey::NextId, &(id + 1));
        let vault = Vault {
            id,
            owner: owner.clone(),
            beneficiary: beneficiary.clone(),
            token,
            name: name.clone(),
            target_amount,
            principal_deposited: 0,
            yield_shares: 0,
            advance_drawn: 0,
            unlock_timestamp,
            is_settled: false,
        };
        save(&env, &vault);
        let ukey = DataKey::UserVaults(owner.clone());
        let mut list: Vec<u64> = env.storage().persistent().get(&ukey).unwrap_or(vec![&env]);
        list.push_back(id);
        env.storage().persistent().set(&ukey, &list);
        env.storage().persistent().extend_ttl(&ukey, TTL_THRESHOLD, TTL_EXTEND);
        bump_instance(&env);
        VaultCreated {
            vault_id: id,
            owner,
            beneficiary,
            name,
            target_amount,
            unlock_timestamp,
        }
        .publish(&env);
        id
    }

    pub fn deposit(env: Env, vault_id: u64, amount: i128) {
        let mut v = load(&env, vault_id);
        v.owner.require_auth();
        if v.is_settled {
            fail(&env, Error::VaultSettled)
        }
        if amount <= 0 {
            fail(&env, Error::InvalidAmount)
        }
        let me = env.current_contract_address();
        token::Client::new(&env, &v.token).transfer(&v.owner, &me, &amount);
        let shares = deposit_to_strategy(&env, &v.token, amount);
        v.principal_deposited = add(&env, v.principal_deposited, amount);
        v.yield_shares = add(&env, v.yield_shares, shares);
        save(&env, &v);
        bump_instance(&env);
        Deposited {
            vault_id,
            amount,
            shares,
        }
        .publish(&env);
    }

    pub fn draw_advance(env: Env, vault_id: u64, amount: i128) {
        let mut v = load(&env, vault_id);
        v.owner.require_auth();
        if v.is_settled {
            fail(&env, Error::VaultSettled)
        }
        let max_advance = sub(&env, cap_total(&env, v.principal_deposited), v.advance_drawn);
        if amount <= 0 || amount > max_advance {
            fail(&env, Error::ExceedsEmergencyCap)
        }
        let me = env.current_contract_address();
        let burned = StrategyClient::new(&env, &adapter(&env)).withdraw_assets(&me, &v.owner, &amount);
        v.yield_shares = sub(&env, v.yield_shares, burned);
        v.advance_drawn = add(&env, v.advance_drawn, amount);
        save(&env, &v);
        bump_instance(&env);
        AdvanceDrawn {
            vault_id,
            amount,
            total_drawn: v.advance_drawn,
        }
        .publish(&env);
    }

    /// Applies accrued yield to the advance first, then pulls at most
    /// `max_cash_amount` from the owner for whatever is still owed.
    pub fn repay_advance(env: Env, vault_id: u64, max_cash_amount: i128) {
        let mut v = load(&env, vault_id);
        v.owner.require_auth();
        if v.is_settled {
            fail(&env, Error::VaultSettled)
        }
        if v.advance_drawn <= 0 {
            fail(&env, Error::NothingToRepay)
        }
        if max_cash_amount < 0 {
            fail(&env, Error::InvalidAmount)
        }
        let view = view_of(&env, v.clone());
        // Yield is already inside the vault; crediting it just re-labels it as
        // restored principal.
        let yield_credit = view.accrued_yield.min(v.advance_drawn);
        v.advance_drawn = sub(&env, v.advance_drawn, yield_credit);

        let cash = v.advance_drawn.min(max_cash_amount);
        if cash > 0 {
            let me = env.current_contract_address();
            token::Client::new(&env, &v.token).transfer(&v.owner, &me, &cash);
            let shares = deposit_to_strategy(&env, &v.token, cash);
            v.yield_shares = add(&env, v.yield_shares, shares);
            v.advance_drawn = sub(&env, v.advance_drawn, cash);
        }
        save(&env, &v);
        bump_instance(&env);
        AdvanceRepaid {
            vault_id,
            yield_credit,
            cash_paid: cash,
            remaining_advance: v.advance_drawn,
        }
        .publish(&env);
    }

    pub fn unlock_and_disburse(env: Env, vault_id: u64) -> i128 {
        let mut v = load(&env, vault_id);
        v.owner.require_auth();
        if v.is_settled {
            fail(&env, Error::VaultSettled)
        }
        if env.ledger().timestamp() < v.unlock_timestamp {
            fail(&env, Error::VaultStillLocked)
        }
        // Any advance not repaid is already in the owner's hands, so it is
        // netted out simply by disbursing what remains in the strategy.
        let amount = if v.yield_shares > 0 {
            let me = env.current_contract_address();
            StrategyClient::new(&env, &adapter(&env)).withdraw(&me, &v.beneficiary, &v.yield_shares)
        } else {
            0
        };
        let unpaid = v.advance_drawn;
        v.yield_shares = 0;
        v.is_settled = true;
        save(&env, &v);
        bump_instance(&env);
        Disbursed {
            vault_id,
            beneficiary: v.beneficiary.clone(),
            amount,
            unpaid_advance: unpaid,
        }
        .publish(&env);
        amount
    }

    /// Demo-only: the admin adds `amount` of real tokens to one vault's
    /// strategy position, standing in for months of Blend/DeFindex yield.
    pub fn accrue_demo_yield(env: Env, vault_id: u64, amount: i128) {
        let a = admin(&env);
        a.require_auth();
        let mut v = load(&env, vault_id);
        if v.is_settled {
            fail(&env, Error::VaultSettled)
        }
        if amount <= 0 {
            fail(&env, Error::InvalidAmount)
        }
        let me = env.current_contract_address();
        token::Client::new(&env, &v.token).transfer(&a, &me, &amount);
        let shares = deposit_to_strategy(&env, &v.token, amount);
        v.yield_shares = add(&env, v.yield_shares, shares);
        save(&env, &v);
        bump_instance(&env);
        YieldAccrued { vault_id, amount }.publish(&env);
    }

    pub fn get_vault(env: Env, vault_id: u64) -> VaultView {
        view_of(&env, load(&env, vault_id))
    }

    pub fn get_user_vaults(env: Env, owner: Address) -> Vec<u64> {
        env.storage()
            .persistent()
            .get(&DataKey::UserVaults(owner))
            .unwrap_or(vec![&env])
    }

    pub fn adapter(env: Env) -> Address {
        adapter(&env)
    }

    pub fn admin(env: Env) -> Address {
        admin(&env)
    }
}
